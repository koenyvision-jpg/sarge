import { test } from 'node:test'
import assert from 'node:assert/strict'
import { advance, buildWorkoutRecord, catchUp, dropLastSet, reorderBlocks, movableBlockIds, setKeepEdits, skipStep, startWorkout } from './engine.js'
import { addLiveExercise, blockStatus, editBlock, editResult, loggedSets, removeLiveBlock, removeLiveExercise } from './liveEdit.js'
import { cueTimeline, renderWav, trackCovers, trackSeconds } from './cueTrack.js'
import { moveExercise } from './adjust.js'

const session = {
  id: 's1', date: '2026-10-12', name: 'Test', transitionSec: 60,
  blocks: [
    { id: 'a', type: 'single', exercises: [{ exerciseId: 'back-squat', sets: 3, reps: 5, restSec: 120, load: 100 }] },
    { id: 'b', type: 'superset', rounds: 2, restBetweenSec: 15, restSec: 60, exercises: [
      { exerciseId: 'db-row', reps: 10, perSide: false }, { exerciseId: 'push-up', reps: 12 },
    ] },
    { id: 'c', type: 'hold', items: [{ exerciseId: 'couch-stretch', holdSec: 30, sides: true }] },
  ],
}
const start = () => startWorkout({ session: structuredClone(session), now: 0 })
const blk = (w, id) => structuredClone(w.session.blocks.find(b => b.id === id))
const shape = (w, id) => w.steps.filter(s => s.blockId === id).map(s => s.kind).join()
const done = (w, reps = 5, load = 100) => advance(w, 1000, { reps, load })
const uniqueIds = w => assert.equal(new Set(w.steps.map(s => s.id)).size, w.steps.length)
const to = (w, pred) => {
  while (!pred(w.steps[w.index])) w = advance(w, 1000, w.steps[w.index].kind === 'set' ? { reps: 10, load: null } : {})
  return w
}

test('changing the load mid-block retargets only what is left', () => {
  let w = done(done(start())) // set 1 and its rest
  const b = blk(w, 'a')
  b.exercises[0].load = 105
  w = editBlock(w, 'a', b, 2000)
  assert.deepEqual(w.steps.filter(s => s.kind === 'set' && s.blockId === 'a').map(s => s.target.load), [100, 105, 105])
  assert.equal(w.steps[w.index].edited.load, 2000)
  assert.deepEqual(w.adjustments, [{ type: 'load', blockId: 'a', exerciseId: 'back-squat', field: 'load', from: 100, to: 105, at: 'during' }])
  const back = blk(w, 'a')
  back.exercises[0].load = 100
  w = editBlock(w, 'a', back, 3000)
  assert.equal(w.adjustments.length, 0, 'changing it back leaves no adjustment')
})

test('adding and cutting sets keeps done sets and the current step', () => {
  for (const onRest of [false, true]) {
    let w = done(start())
    if (!onRest) w = done(w)
    const cur = w.steps[w.index].id
    const b = blk(w, 'a')
    b.exercises[0].sets = 5
    w = editBlock(w, 'a', b, 2000)
    assert.equal(shape(w, 'a'), 'set,rest,set,rest,set,rest,set,rest,set')
    assert.equal(w.steps[w.index].id, cur)
    uniqueIds(w)
    const c = blk(w, 'a')
    c.exercises[0].sets = 2
    w = editBlock(w, 'a', c, 2500)
    assert.equal(shape(w, 'a'), 'set,rest,set')
    assert.equal(w.results['a:0'].load, 100)
  }
})

test('swapping mid-block changes the remaining sets, including to a one-sided lift', () => {
  let w = done(done(start()))
  const b = blk(w, 'a')
  b.exercises[0] = { ...b.exercises[0], exerciseId: 'db-row', perSide: true, load: null }
  w = editBlock(w, 'a', b, 2000)
  const sets = w.steps.filter(s => s.blockId === 'a' && s.kind === 'set')
  assert.deepEqual(sets.map(s => `${s.exerciseId}${s.side || ''}`),
    ['back-squat', 'db-rowLeft', 'db-rowRight', 'db-rowLeft', 'db-rowRight'])
  assert.equal(w.adjustments[0].type, 'swap')
})

test('editing a block that has not started rebuilds it behind its transition', () => {
  let w = start()
  const b = blk(w, 'b')
  b.rounds = 1
  w = editBlock(w, 'b', b, 10)
  assert.equal(shape(w, 'b'), 'transition,set,rest,set')
  w = editBlock(w, 'b', moveExercise(blk(w, 'b'), 1, -1), 20)
  assert.deepEqual(w.steps.filter(s => s.blockId === 'b' && s.kind === 'set').map(s => s.exerciseId), ['push-up', 'db-row'])
  assert.ok(w.adjustments.some(a => a.type === 'reorder' && a.blockId === 'b'))
  w = reorderBlocks(w, ['c', 'b'])
  assert.equal(w.adjustments.filter(a => a.type === 'reorder').length, 2, 'block order is logged separately')
})

test('removing a superset exercise mid-round moves on from it', () => {
  let w = to(start(), s => s.blockId === 'b' && s.exerciseId === 'push-up')
  w = removeLiveExercise(w, 'b', 1, 5000)
  assert.equal(w.steps[w.index].exerciseId, 'db-row')
  assert.equal(w.steps[w.index].setNo, 2)
  assert.equal(w.stepStartedAt, 5000)
  // and the first exercise, while doing the second
  let v = to(start(), s => s.blockId === 'b' && s.exerciseId === 'push-up')
  v = removeLiveExercise(v, 'b', 0, 5000)
  assert.equal(v.steps[v.index].exerciseId, 'push-up')
  assert.deepEqual(v.steps.slice(v.index).filter(s => s.blockId === 'b').map(s => s.kind), ['set', 'rest', 'set'])
})

test('removing blocks: later, current, and the last one left', () => {
  let w = done(start())
  w = removeLiveBlock(w, 'b', 2000)
  assert.deepEqual(w.session.blocks.map(b => b.id), ['a', 'c'])
  assert.equal(w.steps.find(s => s.blockId === 'c').blockIndex, 1)
  w = removeLiveBlock(w, 'a', 3000)
  assert.equal(w.steps[w.index].kind, 'transition')
  assert.equal(loggedSets(w).length, 1, 'the done set stays')
  assert.equal(buildWorkoutRecord(w).blocks[0].exercises[0].sets.length, 1)
  w = removeLiveBlock(w, 'c', 4000)
  assert.equal(w.finishedAt, 4000)
})

test('added exercises come last, can be moved, and vanish cleanly when removed', () => {
  let w = addLiveExercise(start(), 'push-up')
  const id = w.session.blocks.at(-1).id
  assert.equal(shape(w, id), 'transition,set,rest,set,rest,set')
  uniqueIds(w)
  assert.ok(movableBlockIds(w).includes(id))
  assert.equal(blockStatus(w, id), 'next')
  w = setKeepEdits(w, true)
  assert.equal(w.adjustments[0].keep, true)
  w = removeLiveBlock(w, id, 10)
  assert.equal(w.adjustments.length, 0)
  assert.equal(w.steps.length, start().steps.length)
})

test('a finished block cannot be edited; a dropped set stays dropped after a reps change', () => {
  let w = to(start(), s => s.blockId === 'b' && s.kind === 'set')
  assert.equal(editBlock(w, 'a', { ...blk(w, 'a'), exercises: [] }, 1), w)
  w = dropLastSet(w)
  const n = w.steps.length
  const b = blk(w, 'b')
  b.exercises[0].reps = 8
  assert.equal(editBlock(w, 'b', b, 2).steps.length, n)
})

test('correcting a done set changes the log; filling in a skipped one un-skips it', () => {
  let w = editResult(done(start()), 'a:0', { load: 90 })
  w = done(w)
  w = skipStep(w, 2000)
  assert.equal(w.adjustments.length, 1)
  w = editResult(w, 'a:2', { reps: 4 })
  assert.equal(w.adjustments.length, 0)
  assert.deepEqual(buildWorkoutRecord(w).blocks[0].exercises[0].sets, [{ reps: 5, load: 90 }, { reps: 4, load: 100 }])
})

test('cue timeline covers the rest and the overtime nags, and survives an automatic advance', () => {
  const w = advance(start(), 0, { reps: 5, load: 100 }) // 120 s rest, then a 35 s set
  const ev = cueTimeline(w, 0)
  assert.deepEqual(ev.slice(0, 6).map(e => [e.at / 1000, e.cue]),
    [[110, 'warn'], [117, 'tick'], [118, 'tick'], [119, 'tick'], [120, 'go'], [155, 'nag']])
  assert.equal(ev[6].at, 170_000)
  const track = { events: ev, endsAt: trackSeconds(ev, 0) * 1000 }
  const later = catchUp(w, 120_100)
  assert.ok(trackCovers(track, cueTimeline(later, 120_100), 120_100))
  assert.ok(!trackCovers(track, cueTimeline(advance(later, 130_000, {}), 130_000), 130_000))
  assert.deepEqual(cueTimeline({ ...w, pausedAt: 5 }, 10), [])
})

test('rendered track is a valid WAV with sound only at the cues', () => {
  const wav = renderWav([{ at: 2000, cue: 'tick' }], 0, 5)
  assert.equal(wav.length, 44 + 5 * 8000)
  const loud = [...wav.slice(44)].map((v, i) => (v !== 128 ? i / 8000 : null)).filter(v => v != null)
  assert.ok(loud[0] >= 2 && loud.at(-1) <= 2.1)
})
