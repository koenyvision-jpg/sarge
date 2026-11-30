import { useState } from 'react'
import { formatDuration } from '../lib/dates.js'
import { EXERCISES, alternativesFor, equipmentSummary, getExercise, isAvailable, loadStep, usesLoad } from '../lib/exercises.js'
import { moveExercise } from '../lib/adjust.js'
import { Sheet, Stepper } from './ui.jsx'
import { ExerciseInfoButton, ExerciseName } from './ExerciseInfo.jsx'

const fmtRest = s => formatDuration(s)
const ROUNDS = { superset: 3, circuit: 3, interval: 4 } // what the engine assumes when the plan leaves it out

function Row({ label, children }) {
  return <div className="edit-row"><span className="small bold">{label}</span>{children}</div>
}

function repsNumber(reps) {
  return typeof reps === 'number' ? reps : parseInt(String(reps).match(/\d+/g)?.pop() || '10', 10)
}

function MoveButtons({ i, count, onMove }) {
  if (!onMove || count < 2) return null
  return (
    <>
      <button type="button" className="btn small" disabled={i === 0} aria-label="Move up" onClick={() => onMove(i, -1)}>↑</button>
      <button type="button" className="btn small" disabled={i === count - 1} aria-label="Move down" onClick={() => onMove(i, 1)}>↓</button>
    </>
  )
}

function ExerciseEditor({ e, showSets, minSets = 1, onChange, onSwap, onRemove, last, move }) {
  const set = patch => onChange({ ...e, ...patch })
  const weighted = usesLoad(e.exerciseId)
  const prevLoad = last(e.exerciseId)?.sets?.at(-1)?.load
  return (
    <div className="stack tight">
      <div className="row between">
        <ExerciseName exerciseId={e.exerciseId} />
        <span className="row" style={{ gap: 6 }}>
          {move}
          <button className="btn small" onClick={onSwap}>Swap</button>
          {onRemove && <button className="btn small danger" onClick={onRemove} aria-label="Remove exercise">✕</button>}
        </span>
      </div>
      {showSets && <Row label="Warm-up sets"><Stepper label="warm-up sets" value={e.warmupSets || 0} min={0} max={5} onChange={v => set({ warmupSets: v })} /></Row>}
      {showSets && <Row label="Sets"><Stepper label="sets" value={e.sets || 3} min={minSets} max={10} onChange={v => set({ sets: v })} /></Row>}
      <Row label="Reps">
        <Stepper label="reps" value={repsNumber(e.reps)} min={1} max={100}
          format={v => (String(e.reps).match(/\D/) && v === repsNumber(e.reps) ? e.reps : v)}
          onChange={v => set({ reps: v })} />
      </Row>
      {weighted && (
        <Row label="Load">
          <Stepper label="load" value={e.load ?? 0} min={0} max={500} step={loadStep(e.exerciseId)} decimal
            format={v => (v ? `${v} kg` : '—')}
            onChange={v => set({ load: v || null })} />
        </Row>
      )}
      {weighted && !e.load && prevLoad ? <button className="btn small ghost" onClick={() => set({ load: prevLoad })}>Use last: {prevLoad} kg</button> : null}
      {showSets && <Row label="Rest"><Stepper label="rest" value={e.restSec ?? 90} min={0} max={600} step={15} typing={false} format={fmtRest} onChange={v => set({ restSec: v })} /></Row>}
    </div>
  )
}

/**
 * Fields to edit one block, before or during a workout. `minRounds`: rounds (or sets) already
 * under way; `canMove`: whether its exercises may change order.
 */
export function BlockEditor({ block: b, onChange, onSwap, onRemoveExercise, last, minRounds = 1, canMove = true }) {
  const onMove = canMove ? (i, dir) => onChange(blk => moveExercise(blk, i, dir)) : null
  const patch = p => onChange(blk => ({ ...blk, ...p }))
  if (b.type === 'single') {
    const e = b.exercises[0]
    return <ExerciseEditor e={e} showSets minSets={minRounds} last={last} onSwap={() => onSwap(0, e.exerciseId)}
      onChange={ne => onChange(blk => ({ ...blk, exercises: [ne] }))} />
  }
  if (b.type === 'superset' || b.type === 'circuit') {
    return (
      <>
        <Row label="Rounds"><Stepper label="rounds" value={b.rounds || ROUNDS[b.type]} min={minRounds} max={10} onChange={v => patch({ rounds: v })} /></Row>
        <Row label="Between moves"><Stepper label="rest between" value={b.restBetweenSec ?? 15} min={0} max={120} step={5} typing={false} format={v => `${v}s`} onChange={v => patch({ restBetweenSec: v })} /></Row>
        <Row label="Rest after round"><Stepper label="rest after round" value={b.restSec ?? 90} min={0} max={600} step={15} typing={false} format={fmtRest} onChange={v => patch({ restSec: v })} /></Row>
        {b.exercises.map((e, i) => (
          <div key={i} className="card tight" style={{ background: 'var(--surface)' }}>
            <ExerciseEditor e={e} last={last} move={<MoveButtons i={i} count={b.exercises.length} onMove={onMove} />} onSwap={() => onSwap(i, e.exerciseId)} onRemove={() => onRemoveExercise(i)}
              onChange={ne => onChange(blk => ({ ...blk, exercises: blk.exercises.map((x, k) => (k === i ? ne : x)) }))} />
          </div>
        ))}
      </>
    )
  }
  if (b.type === 'interval') {
    return (
      <>
        <Row label={<ExerciseName exerciseId={b.exerciseId} className="" />}><button className="btn small" onClick={() => onSwap('self', b.exerciseId)}>Swap</button></Row>
        <Row label="Rounds"><Stepper label="rounds" value={b.rounds || ROUNDS[b.type]} min={minRounds} max={20} onChange={v => patch({ rounds: v })} /></Row>
        <Row label="Work"><Stepper label="work" value={b.workSec} min={10} max={1200} step={15} typing={false} format={fmtRest} onChange={v => patch({ workSec: v })} /></Row>
        <Row label="Rest"><Stepper label="rest" value={b.restSec} min={0} max={600} step={15} typing={false} format={fmtRest} onChange={v => patch({ restSec: v })} /></Row>
      </>
    )
  }
  if (b.type === 'cardio') {
    return (
      <>
        <Row label={<ExerciseName exerciseId={b.exerciseId} className="" />}><button className="btn small" onClick={() => onSwap('self', b.exerciseId)}>Swap</button></Row>
        <Row label="Duration"><Stepper label="duration" value={b.durationMin} min={5} max={240} step={5} format={v => `${v} min`} onChange={v => patch({ durationMin: v })} /></Row>
      </>
    )
  }
  // hold
  return (
    <>
      <Row label="Rounds"><Stepper label="rounds" value={b.rounds || 1} min={minRounds} max={6} onChange={v => patch({ rounds: v })} /></Row>
      {b.items.map((it, i) => (
        <div key={i} className="stack tight">
          <div className="row between">
            <ExerciseName exerciseId={it.exerciseId} suffix={it.sides ? ' (each side)' : ''} />
            <span className="row" style={{ gap: 6 }}>
              <MoveButtons i={i} count={b.items.length} onMove={onMove} />
              <button className="btn small" onClick={() => onSwap(i, it.exerciseId)}>Swap</button>
              <button className="btn small danger" onClick={() => onRemoveExercise(i)} aria-label="Remove">✕</button>
            </span>
          </div>
          <Row label="Hold">
            <Stepper label="hold" value={it.holdSec} min={10} max={300} step={5} typing={false} format={fmtRest}
              onChange={v => onChange(blk => ({ ...blk, items: blk.items.map((x, k) => (k === i ? { ...x, holdSec: v } : x)) }))} />
          </Row>
        </div>
      ))}
    </>
  )
}

export function SwapSheet({ swap, equipment, envName, onClose, onPick }) {
  const [showAll, setShowAll] = useState(false)
  if (!swap) return null
  const base = getExercise(swap.exerciseId)
  const options = showAll
    ? EXERCISES.filter(e => e.pattern === base.pattern && e.id !== base.id)
    : alternativesFor(swap.exerciseId, equipment)
  return (
    <Sheet open onClose={onClose}>
      <h2 className="ex-name">Swap {base.name}<ExerciseInfoButton exerciseId={base.id} /></h2>
      <p className="muted small" style={{ marginBottom: 12 }}>{showAll ? 'All alternatives' : `Alternatives you can do at: ${envName}`}</p>
      <div className="list">
        {options.map(e => (
          <div key={e.id} className="list-row pick-row">
            <button className="grow" onClick={() => onPick(e.id)}>
              <div className="bold">{e.name}</div>
              <div className="tiny faint">{equipmentSummary(e)}</div>
            </button>
            <ExerciseInfoButton exerciseId={e.id} />
          </div>
        ))}
        {!options.length && <div className="empty">No alternatives here.</div>}
      </div>
      <button className="btn ghost block" style={{ marginTop: 8 }} onClick={() => setShowAll(!showAll)}>
        {showAll ? 'Only show what I can do here' : 'Show all alternatives'}
      </button>
    </Sheet>
  )
}

const PATTERN_LABEL = {
  squat: 'Squat', hinge: 'Hinge', lunge: 'Lunge', 'h-push': 'Push (horizontal)', 'v-push': 'Push (vertical)',
  'h-pull': 'Pull (horizontal)', 'v-pull': 'Pull (vertical)', 'shoulder-iso': 'Shoulders', 'rear-delt': 'Rear delts',
  biceps: 'Biceps', triceps: 'Triceps', calf: 'Calves', core: 'Core', 'core-hold': 'Core holds', carry: 'Carries',
  cardio: 'Cardio', mobility: 'Mobility',
}

export function AddSheet({ open, equipment, onClose, onPick }) {
  const [q, setQ] = useState('')
  if (!open) return null
  const list = EXERCISES.filter(e => isAvailable(e, equipment) && e.name.toLowerCase().includes(q.toLowerCase()))
  const groups = Object.keys(PATTERN_LABEL).map(p => [p, list.filter(e => e.pattern === p)]).filter(([, l]) => l.length)
  return (
    <Sheet open onClose={onClose}>
      <h2>Add exercise</h2>
      <input placeholder="Search" value={q} onChange={e => setQ(e.target.value)} style={{ margin: '8px 0 12px' }} />
      <div className="stack">
        {groups.map(([p, l]) => (
          <div key={p} className="stack tight">
            <div className="field-label">{PATTERN_LABEL[p]}</div>
            <div className="list">
              {l.map(e => (
                <div key={e.id} className="list-row pick-row">
                  <button className="grow" onClick={() => onPick(e.id)}>{e.name}</button>
                  <ExerciseInfoButton exerciseId={e.id} />
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
    </Sheet>
  )
}
