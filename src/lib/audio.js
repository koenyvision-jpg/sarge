// Sound + voice cues (iPhone web apps can't vibrate).
// Audio must be unlocked by a tap, so call unlockAudio() from the Start button.
//
// iOS gives a web app two choices, and they exclude each other:
//   'mix'         other apps' music keeps playing; our sounds stop when the app is off screen
//   'background'  our sounds keep playing with the phone locked; other apps' music stops

import { CUES, cueTimeline, renderWav, trackCovers, trackSeconds } from './cueTrack.js'

let ctx = null
let enabled = { sound: true, voice: false, audioMode: 'mix' }

const background = () => enabled.sound && enabled.audioMode === 'background'

function applySession() {
  try {
    if (navigator.audioSession) navigator.audioSession.type = background() ? 'playback' : 'ambient'
  } catch { /* not supported */ }
}

export function configureCues(opts) {
  enabled = { ...enabled, ...opts }
  applySession()
  if (!background()) stopTrack()
}

export function unlockAudio() {
  applySession()
  if (!ctx) {
    const AC = window.AudioContext || window.webkitAudioContext
    if (!AC) return
    ctx = new AC()
  }
  wake()
  // A silent blip completes the unlock on older iOS versions.
  tone(440, 0.01, 0.0001)
  if (enabled.voice && 'speechSynthesis' in window) window.speechSynthesis.speak(new SpeechSynthesisUtterance(''))
  if (background()) unlockTrack()
}

/** iOS parks the context ('suspended' or 'interrupted') after a call or when another app plays. */
function wake() {
  if (ctx && ctx.state !== 'running') ctx.resume().catch(() => {})
}
if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') wake() })
}

function tone(freq, dur, vol = 0.25, delay = 0, type = 'sine') {
  if (!ctx || !enabled.sound) return
  wake()
  const t = ctx.currentTime + delay
  const osc = ctx.createOscillator()
  const gain = ctx.createGain()
  osc.type = type
  osc.frequency.value = freq
  gain.gain.setValueAtTime(0, t)
  gain.gain.linearRampToValueAtTime(vol, t + 0.01)
  gain.gain.exponentialRampToValueAtTime(0.0001, t + dur)
  osc.connect(gain).connect(ctx.destination)
  osc.start(t)
  osc.stop(t + dur + 0.02)
}

/** warn: 10 s of rest left · tick: 3-2-1 · go: rest over · nag: overtime · done: hold finished · finish */
export const cues = Object.fromEntries(Object.entries(CUES).map(([name, tones]) =>
  [name, () => tones.forEach(([f, d, v, delay, type]) => tone(f, d, v, delay, type))]))

/** Cue on a timer. Silent while the background track plays, which already has it. */
export const timedCues = Object.fromEntries(Object.keys(CUES).map(name =>
  [name, () => { if (!trackPlaying()) cues[name]() }]))

export function say(text) {
  if (!enabled.voice || !('speechSynthesis' in window)) return
  const u = new SpeechSynthesisUtterance(text)
  u.rate = 1.05
  window.speechSynthesis.cancel()
  window.speechSynthesis.speak(u)
}

// ── Background track ──────────────────────────────────────────────────────

let el = null
let url = null
let track = null // { events, startedAt, endsAt }
let onTrackEnd = null

// Playing and on time: after a call or a stall the track runs late, and its cues can't be trusted.
const MAX_DRIFT_SEC = 1.5
const trackPlaying = () => !!track && !!el && !el.paused &&
  Math.abs((Date.now() - track.startedAt) / 1000 - el.currentTime) < MAX_DRIFT_SEC

function element() {
  if (!el) {
    el = new Audio()
    el.preload = 'auto'
    el.addEventListener('ended', () => { track = null; onTrackEnd?.() })
  }
  return el
}

function load(bytes) {
  const old = url
  url = URL.createObjectURL(new Blob([bytes], { type: 'audio/wav' }))
  element().src = url
  if (old) URL.revokeObjectURL(old)
}

/** iOS only lets an element start by itself after it has been played once from a tap. */
function unlockTrack() {
  if (trackPlaying()) return
  load(renderWav([], 0, 1))
  element().play().catch(() => {})
}

export function stopTrack() {
  track = null
  if (!el) return
  el.pause()
  if ('mediaSession' in navigator) navigator.mediaSession.playbackState = 'none'
}

/** Keep the background track in line with the workout. Call on every workout change. */
export function syncTrack(workout, { title, onEnd, onToggle } = {}) {
  if (!background() || !workout || workout.pausedAt || workout.finishedAt) return stopTrack()
  onTrackEnd = onEnd
  if ('mediaSession' in navigator && 'MediaMetadata' in window) {
    navigator.mediaSession.metadata = new MediaMetadata({ title, artist: 'Sarge', album: workout.name })
    navigator.mediaSession.setActionHandler('pause', onToggle)
    navigator.mediaSession.setActionHandler('play', onToggle)
  }
  const now = Date.now()
  const events = cueTimeline(workout, now)
  if (trackPlaying() && trackCovers(track, events, now)) return
  const seconds = trackSeconds(events, now)
  load(renderWav(events, now, seconds))
  const mine = track = { events, startedAt: now, endsAt: now + seconds * 1000 }
  element().play()
    .then(() => { if ('mediaSession' in navigator) navigator.mediaSession.playbackState = 'playing' })
    .catch(() => { if (track === mine) track = null }) // needs a tap first: live cues take over
}
