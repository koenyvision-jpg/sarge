// Edits to a workout that is already running. Logged work never changes shape: only steps that
// haven't happened are rebuilt, so results, notes and timing stay attached to what was done.

import { clockOf, compileSession, expectedSetSec, noteEdit } from './engine.js'
import { addExerciseBlock, blockExercises, diffSession, removeExercise as removeFromSession } from './adjust.js'

const isWork = s => s.kind === 'set' || s.kind === 'timed' || s.kind === 'cardio'

const keyNoSide = s => [s.kind, s.exIndex ?? '', s.warmup ? 'w' : '', s.setNo ?? ''].join('|')
const key = s => `${keyNoSide(s)}|${s.side || ''}`

/** Renumber blocks after adding or removing some, and finish if nothing is left to do. */
function settle(state, now) {
  const withSteps = new Set(state.steps.map(s => s.blockId))
  const blocks = state.session.blocks.filter(b => withSteps.has(b.id))
  const at = new Map(blocks.map((b, i) => [b.id, i]))
  const steps = state.steps.map(s => (at.get(s.blockId) === s.blockIndex ? s : { ...s, blockIndex: at.get(s.blockId) }))
  const finished = state.index >= steps.length
  return { ...state, steps, session: { ...state.session, blocks }, finishedAt: finished ? clockOf(state, now) : null }
}

/** 'done' | 'now' | 'next': has any of this block's work happened, or is it under way? */
export function blockStatus(state, blockId) {
  const own = state.steps.map((s, i) => ({ s, i })).filter(x => x.s.blockId === blockId)
  const started = own.some(({ s, i }) => i < state.index ? isWork(s) : i === state.index && s.kind !== 'transition')
  if (!started) return 'next'
  return own.some(({ i }) => i >= state.index) ? 'now' : 'done'
}

const SCALAR = new Set(['sets', 'reps', 'load', 'rest'])

function logDiff(state, before, after) {
  if (after.addedLive) return state.adjustments
  let s = state
  for (const raw of diffSession({ blocks: [before] }, { blocks: [after] })) {
    const d = { ...raw, at: 'during' }
    let adjustments
    if (SCALAR.has(d.type)) {
      adjustments = noteEdit(s, d, a => a.blockId === d.blockId && a.field === d.field && a.exerciseId === d.exerciseId)
    } else if (d.type === 'swap') adjustments = noteEdit(s, d, a => a.blockId === d.blockId && a.to === d.from)
    else if (d.type === 'reorder') adjustments = noteEdit(s, d, a => a.blockId === d.blockId)
    else adjustments = [...s.adjustments, { ...d, ...(s.keepEdits ? { keep: true } : {}) }]
    s = { ...s, adjustments }
  }
  return s.adjustments
}

/** Stamp exercises whose reps or load changed, so the new target beats "what you did last set". */
function stampEdits(before, after, now) {
  if (!after.exercises) return after
  return {
    ...after,
    exercises: after.exercises.map((e, i) => {
      const o = before.exercises?.length === after.exercises.length ? before.exercises[i] : null
      if (!o || o.exerciseId !== e.exerciseId) return e
      const edited = {
        ...(e.edited || {}),
        ...(o.reps !== e.reps ? { reps: now } : {}),
        ...((o.load ?? null) !== (e.load ?? null) ? { load: now } : {}),
      }
      return Object.keys(edited).length ? { ...e, edited } : e
    }),
  }
}

/** Everything about a block except reps and load; keys sorted so their order doesn't matter. */
const structure = b => JSON.stringify({
  ...b,
  exercises: b.exercises?.map(e => Object.entries(e).filter(([k]) => k !== 'reps' && k !== 'load' && k !== 'edited').sort()),
})

/**
 * Replace a block that isn't finished. Sets already done stay as logged; the set under way
 * takes the new target, and everything after it is rebuilt from the new block.
 * `removedIndex`: the exercise just taken out, so earlier steps keep pointing at the right one.
 */
export function editBlock(state, blockId, nextBlock, now, { removedIndex = null } = {}) {
  const before = state.session.blocks.find(b => b.id === blockId)
  const status = blockStatus(state, blockId)
  if (!before || status === 'done') return state
  const block = stampEdits(before, nextBlock, now)
  const session = { ...state.session, blocks: state.session.blocks.map(b => (b.id === blockId ? block : b)) }
  const base = { ...state, session, adjustments: logDiff(state, before, block) }

  // Only reps/load changed: retarget in place, which keeps dropped sets dropped.
  if (structure(before) === structure(block)) {
    const steps = state.steps.map((s, i) => {
      const e = s.blockId === blockId && i >= state.index && s.kind === 'set' && !s.warmup ? block.exercises?.[s.exIndex] : null
      return e ? {
        ...s, target: { ...s.target, reps: e.reps, load: e.load ?? null }, expectedSec: expectedSetSec(e.reps),
        ...(e.edited ? { edited: e.edited } : {}),
      } : s
    })
    return { ...base, steps }
  }

  const seq = (state.editSeq || 0) + 1
  const compiled = compileSession({ blocks: [block] }).map((s, n) => ({ ...s, id: `${blockId}:e${seq}-${n}` }))
  if (status === 'next') {
    const first = state.steps.findIndex(s => s.blockId === blockId && s.kind !== 'transition')
    const own = s => s.blockId === blockId && s.kind !== 'transition'
    const steps = [...state.steps.slice(0, first), ...compiled, ...state.steps.slice(first).filter(s => !own(s))]
    return settle({ ...base, steps, editSeq: seq }, now)
  }

  const remap = s => {
    if (removedIndex == null || s.blockId !== blockId || s.exIndex == null) return s
    return s.exIndex === removedIndex ? { ...s, exIndex: -1 } : s.exIndex > removedIndex ? { ...s, exIndex: s.exIndex - 1 } : s
  }
  const past = state.steps.slice(0, state.index).map(remap)
  const current = remap(state.steps[state.index])
  const after = state.steps.slice(state.index + 1).filter(s => s.blockId !== blockId)

  // Exact match first; if the exercise became (or stopped being) one-sided, match the set.
  const find = (s, last) => {
    const exact = compiled.findIndex(c => key(c) === key(s))
    if (exact >= 0) return exact
    const same = c => isWork(c) && keyNoSide(c) === keyNoSide(s)
    return last ? compiled.findLastIndex(same) : compiled.findIndex(same)
  }
  let pos = -1
  for (const s of past) if (s.blockId === blockId && isWork(s)) pos = Math.max(pos, find(s, true))

  let keep = null
  if (isWork(current)) {
    const at = find(current, false)
    // Still on the set it was on, unless that set was already covered by what's done.
    if (at > pos) {
      keep = { ...compiled[at], id: current.id }
      pos = at
    }
  }
  let future = compiled.slice(pos + 1)
  const dropLeadingRests = () => { while (future[0]?.kind === 'rest') future = future.slice(1) }
  if (current.kind === 'rest') {
    dropLeadingRests()
    if (future.length) {
      const twin = compiled.find(c => c.kind === 'rest' && c.restField === current.restField)
      keep = twin ? { ...current, durationSec: twin.durationSec } : current
    }
  }
  if (!keep) dropLeadingRests()
  const steps = [...past, ...(keep ? [keep] : []), ...future, ...after]
  // The step under way is gone: the next one starts now.
  const moved = keep ? {} : { stepStartedAt: clockOf(state, now), stepExtraSec: 0 }
  return settle({ ...base, steps, editSeq: seq, ...moved }, now)
}

/** Take a block out. Sets already logged in it stay in the log. */
export function removeLiveBlock(state, blockId, now) {
  const block = state.session.blocks.find(b => b.id === blockId)
  const status = blockStatus(state, blockId)
  if (!block || status === 'done') return state
  const losesCurrent = state.steps[state.index].blockId === blockId
  const steps = state.steps.filter((s, i) => i < state.index || s.blockId !== blockId)
  const own = a => a.at === 'during' && a.blockId === blockId
  const adjustments = block.addedLive && status === 'next'
    ? state.adjustments.filter(a => !own(a)) // added and removed again: nothing happened
    : [...state.adjustments, {
      type: 'remove', blockId, exerciseIds: blockExercises(block).map(e => e.exerciseId), at: 'during',
      ...(state.keepEdits ? { keep: true } : {}),
    }]
  return settle({
    ...state, steps, adjustments,
    ...(losesCurrent ? { stepStartedAt: clockOf(state, now), stepExtraSec: 0 } : {}),
  }, now)
}

export function removeLiveExercise(state, blockId, k, now) {
  const block = state.session.blocks.find(b => b.id === blockId)
  if (blockExercises(block).length <= 1) return removeLiveBlock(state, blockId, now)
  const next = removeFromSession(state.session, blockId, k).blocks.find(b => b.id === blockId)
  return editBlock(state, blockId, next, now, { removedIndex: k })
}

/** Add an exercise as a new block at the end of the workout. */
export function addLiveExercise(state, exerciseId) {
  const added = { ...addExerciseBlock(state.session, exerciseId).blocks.at(-1), addedLive: true }
  const session = { ...state.session, blocks: [...state.session.blocks, added] }
  // An empty first block makes the compiler put a transition in front, like any later block.
  const steps = compileSession({ ...session, blocks: [{ id: '_' }, added] })
    .map(s => ({ ...s, blockIndex: session.blocks.length - 1 }))
  return {
    ...state, session, steps: [...state.steps, ...steps],
    adjustments: [...state.adjustments, {
      type: 'add', blockId: added.id, exerciseIds: [exerciseId], at: 'during', ...(state.keepEdits ? { keep: true } : {}),
    }],
  }
}

/** Sets that have been logged or skipped so far. */
export function loggedSets(state, filter = () => true) {
  return state.steps.filter(s => s.kind === 'set' && state.results[s.id] && filter(s))
}

/** Correct the numbers of a set that's already done. Filling in a skipped set un-skips it. */
export function editResult(state, stepId, patch) {
  const old = state.results[stepId]
  const step = state.steps.find(s => s.id === stepId)
  if (!old || !step) return state
  const wasSkipped = old.skipped
  const next = { reps: step.target?.reps, load: step.target?.load ?? null, ...old, ...patch }
  delete next.skipped
  let adjustments = state.adjustments
  if (wasSkipped) {
    if (typeof next.reps !== 'number') next.reps = parseInt(String(next.reps).match(/\d+/)?.[0] || '0', 10)
    const i = adjustments.findIndex(a => a.type === 'skip' && a.kind === 'set' && a.exerciseId === step.exerciseId &&
      a.setNo === step.setNo && (a.side || null) === (step.side || null))
    if (i >= 0) adjustments = adjustments.filter((_, k) => k !== i)
  }
  return { ...state, adjustments, results: { ...state.results, [stepId]: next } }
}
