// Background sound: the web page is frozen while the phone is locked, so timers can't beep.
// Instead the upcoming cues are rendered into one audio file that the phone keeps playing.

import { NAG_EVERY_SEC, autoAdvances, currentStepDuration, stepDuration } from './engine.js'

/** Each cue is a list of tones: [frequency, seconds, volume, delay, wave]. */
export const CUES = {
  warn: [[880, 0.12, 0.25, 0], [880, 0.12, 0.25, 0.18]],
  tick: [[660, 0.08, 0.2, 0]],
  go: [[660, 0.12, 0.25, 0], [880, 0.12, 0.25, 0.14], [1175, 0.25, 0.3, 0.28]],
  nag: [[330, 0.18, 0.3, 0, 'square'], [330, 0.18, 0.3, 0.26, 'square']],
  done: [[1175, 0.1, 0.25, 0], [880, 0.18, 0.25, 0.12]],
  finish: [523, 659, 784, 1047].map((f, i) => [f, 0.22, 0.25, i * 0.15]),
}

const NAG_FOR_SEC = 600
export const MAX_TRACK_SEC = 2700

/** Every cue from `now` until you have to act (and the overtime nags after): [{ at: epoch ms, cue }]. */
export function cueTimeline(state, now) {
  if (!state || state.pausedAt || state.finishedAt) return []
  const out = []
  const push = (at, cue) => { if (at > now && at <= now + MAX_TRACK_SEC * 1000) out.push({ at: Math.round(at), cue }) }
  let start = state.stepStartedAt
  for (let i = state.index; i < state.steps.length; i++) {
    const step = state.steps[i]
    const total = i === state.index ? currentStepDuration(state) : stepDuration(step, state.restScale)
    const end = start + total * 1000
    if (step.kind === 'cardio') {
      push(end, 'done')
      break
    }
    if (!autoAdvances(step)) {
      // First nag just after time's up, then every 15 s.
      for (let k = 0; k * NAG_EVERY_SEC <= NAG_FOR_SEC; k++) push(end + k * NAG_EVERY_SEC * 1000, 'nag')
      break
    }
    if (step.kind !== 'timed' && total >= 30) push(end - 10_000, 'warn')
    for (const n of [3, 2, 1]) if (total >= n) push(end - n * 1000, 'tick')
    const next = state.steps[i + 1]
    push(end, !next ? 'finish' : next.kind === 'rest' || next.kind === 'transition' ? 'done' : 'go')
    start = end
  }
  return out
}

/** Does a track already playing cover this timeline? Rebuilding it would cut off a cue mid-beep. */
export function trackCovers(track, events, now) {
  if (!track || track.endsAt < now + 30_000) return false
  const left = track.events.filter(e => e.at > now)
  const want = events.filter(e => e.at <= track.endsAt)
  return left.length === want.length && left.every((e, i) => e.cue === want[i].cue && Math.abs(e.at - want[i].at) < 60)
}

export function trackSeconds(events, now) {
  const last = events.length ? (events.at(-1).at - now) / 1000 : 0
  return Math.min(MAX_TRACK_SEC, Math.ceil(Math.max(600, last + 30)))
}

const RATE = 8000
const GAIN = 2

/** 8 kHz 8-bit mono WAV with the cues at their times. ~0.5 MB a minute, and silence costs nothing to fill. */
export function renderWav(events, now, seconds) {
  const n = Math.round(seconds * RATE)
  const bytes = new Uint8Array(44 + n)
  const view = new DataView(bytes.buffer)
  const text = (at, s) => { for (let i = 0; i < s.length; i++) bytes[at + i] = s.charCodeAt(i) }
  text(0, 'RIFF'); view.setUint32(4, 36 + n, true); text(8, 'WAVEfmt ')
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true)
  view.setUint32(24, RATE, true); view.setUint32(28, RATE, true)
  view.setUint16(32, 1, true); view.setUint16(34, 8, true)
  text(36, 'data'); view.setUint32(40, n, true)
  bytes.fill(128, 44)
  for (const { at, cue } of events) {
    for (const [freq, dur, vol, delay, wave] of CUES[cue]) {
      const first = Math.round(((at - now) / 1000 + delay) * RATE)
      const len = Math.round(dur * RATE)
      for (let i = 0; i < len; i++) {
        const k = first + i
        if (k < 0 || k >= n) continue
        const t = i / RATE
        const env = Math.min(1, t / 0.01, (dur - t) / 0.03)
        const sine = Math.sin(2 * Math.PI * freq * t)
        bytes[44 + k] = 128 + Math.round(127 * Math.min(1, vol * GAIN) * env * (wave === 'square' ? Math.sign(sine) : sine))
      }
    }
  }
  return bytes
}
