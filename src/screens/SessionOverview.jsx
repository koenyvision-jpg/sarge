import { useMemo, useState } from 'react'
import { useStore } from '../lib/store.jsx'
import { useNow } from '../lib/hooks.js'
import { unlockAudio } from '../lib/audio.js'
import { formatClock, formatDay, formatDuration, todayISO } from '../lib/dates.js'
import { estimateByBlock, estimateSessionSec, isPerSide, lastPerformance, summarizeSets } from '../lib/engine.js'
import {
  equipmentLabel, isAvailable, missingEquipment,
} from '../lib/exercises.js'
import {
  adaptToEnvironment, addExerciseBlock, blockExercises, diffSession, moveBlock, removeBlock, removeExercise,
  swapExercise, unavailableExercises, updateBlock,
} from '../lib/adjust.js'
import { toast } from '../components/ui.jsx'
import { ExerciseName } from '../components/ExerciseInfo.jsx'
import { AddSheet, BlockEditor, SwapSheet } from '../components/BlockEditor.jsx'
import { OutsideLogSheet } from '../components/ManualLogs.jsx'
import { cardioBlockOf } from '../lib/manualLogs.js'

const GROUP_LABEL = { superset: 'Superset', circuit: 'Circuit', interval: 'Intervals', hold: 'Mobility / holds', cardio: 'Cardio' }
const fmtRest = s => formatDuration(s)

export default function SessionOverview({ session, onClose, onStart }) {
  const { environments, records } = useStore()
  const original = useMemo(() => structuredClone(session), [session])
  const [draft, setDraft] = useState(original)
  const [envId, setEnvId] = useState(session.environment || environments[0]?.id)
  const [openId, setOpenId] = useState(null)
  const [swap, setSwap] = useState(null) // { blockId, key, exerciseId }
  const [adding, setAdding] = useState(false)
  const [outside, setOutside] = useState(false)
  const now = useNow(30000)
  const today = todayISO()
  const readOnly = session.status === 'done'

  const env = environments.find(e => e.id === envId) || environments[0]
  const estSec = estimateSessionSec(draft)
  const perBlock = estimateByBlock(draft)
  const targetSec = (draft.targetDurationMin || 0) * 60
  const overTarget = targetSec ? estSec - targetSec : 0
  const missing = unavailableExercises(draft, env.equipment)
  const adjustments = diffSession(original, draft, { fromEnv: session.environment, toEnv: envId })
  const last = id => lastPerformance(id, records)

  const edit = fn => setDraft(d => fn(d))
  const adaptAll = () => {
    const { session: next, unresolved } = adaptToEnvironment(draft, env.equipment)
    setDraft(next)
    toast(unresolved.length ? `${unresolved.length} exercise(s) have no ${env.name} alternative` : `Adapted for ${env.name}`)
  }
  const start = () => {
    unlockAudio()
    onStart({ ...draft, environment: envId, date: today }, adjustments, envId)
  }

  return (
    <div className="fullscreen">
      <div className="fullscreen-inner">
        <div className="topbar">
          <button className="icon-btn" onClick={onClose} aria-label="Back">←</button>
          <div className="title ellipsis">{formatDay(session.date, today)}{session.time ? ` · ${session.time}` : ''}</div>
          {adjustments.length > 0 && !readOnly
            ? <button className="btn small ghost" onClick={() => { setDraft(original); setEnvId(session.environment) }}>Reset</button>
            : <span style={{ width: 40 }} />}
        </div>

        <div className="stack" style={{ padding: '4px var(--gutter) 16px' }}>
          <div>
            <h1 className="page-title" style={{ fontSize: 28 }}>{draft.name}</h1>
            <div className="muted">{draft.focus}</div>
          </div>

          <div className="card stack tight">
            <div className="duration-bar">
              <span className="big">{Math.round(estSec / 60)}<span style={{ fontSize: 18, fontWeight: 700 }}> min</span></span>
              {targetSec > 0 && <span className="muted small">target {draft.targetDurationMin} min</span>}
            </div>
            {!readOnly && <div className="small muted tnum">Start now → done by <b style={{ color: 'var(--text)' }}>{formatClock(now + estSec * 1000)}</b></div>}
            {overTarget > 5 * 60 && !readOnly && (
              <div className="callout small">This runs <b>{Math.round(overTarget / 60)} min</b> over the target. Cut something or stay sharp on rests.</div>
            )}
          </div>

          {!readOnly && (
            <div className="stack tight">
              <div className="field-label">Where are you training?</div>
              <div className="chips scroll">
                {environments.map(e => (
                  <button key={e.id} className={`chip${e.id === envId ? ' on' : ''}`} onClick={() => setEnvId(e.id)}>{e.name}</button>
                ))}
              </div>
              {missing.length > 0 && (
                <div className="callout small row between">
                  <span>{missing.length} exercise{missing.length > 1 ? 's' : ''} need equipment {env.name} doesn't have.</span>
                  <button className="btn small primary" onClick={adaptAll}>Adapt</button>
                </div>
              )}
            </div>
          )}

          {draft.notes && <div className="card tight small muted">{draft.notes}</div>}

          {!readOnly && <div className="small muted">Tap a block to change weight, reps, sets or exercises. Arrows change the order.</div>}
          <div className="stack">
            {draft.blocks.map((b, i) => (
              <BlockCard
                key={b.id}
                block={b}
                index={i}
                count={draft.blocks.length}
                estSec={perBlock[b.id] || 0}
                open={openId === b.id && !readOnly}
                readOnly={readOnly}
                onToggle={() => setOpenId(openId === b.id ? null : b.id)}
                equipment={env.equipment}
                last={last}
                onChange={fn => edit(d => updateBlock(d, b.id, fn))}
                onMove={dir => edit(d => moveBlock(d, b.id, dir))}
                onRemove={() => { edit(d => removeBlock(d, b.id)); setOpenId(null) }}
                onRemoveExercise={key => edit(d => removeExercise(d, b.id, key))}
                onSwap={(key, exerciseId) => setSwap({ blockId: b.id, key, exerciseId })}
              />
            ))}
            {!readOnly && <button className="btn outline block" onClick={() => setAdding(true)}>+ Add exercise</button>}
          </div>

          {adjustments.length > 0 && !readOnly && (
            <div className="small faint">{adjustments.length} change{adjustments.length > 1 ? 's' : ''} from the plan — your coach will see them.</div>
          )}
        </div>

        <div className="bottombar stack tight">
          {readOnly
            ? <button className="btn block big" disabled>Completed</button>
            : <button className="btn primary block big" onClick={start} disabled={!draft.blocks.length}>
                Start workout · {Math.round(estSec / 60)} min
              </button>}
          {!readOnly && cardioBlockOf(session) && (
            <button className="btn ghost block" onClick={() => setOutside(true)}>Done outside the app</button>
          )}
        </div>
        {outside && <OutsideLogSheet session={session} onClose={() => setOutside(false)} onSaved={onClose} />}
      </div>

      <SwapSheet
        swap={swap}
        equipment={env.equipment}
        envName={env.name}
        onClose={() => setSwap(null)}
        onPick={toId => { edit(d => swapExercise(d, swap.blockId, swap.key, toId)); setSwap(null) }}
      />
      <AddSheet
        open={adding}
        equipment={env.equipment}
        onClose={() => setAdding(false)}
        onPick={id => { edit(d => addExerciseBlock(d, id)); setAdding(false) }}
      />
    </div>
  )
}

function prescription(e) {
  const parts = [`${e.sets ? `${e.sets}×` : ''}${e.reps}`]
  if (e.load) parts[0] += ` @ ${e.load} kg`
  if (isPerSide(e)) parts[0] += ' each side'
  if (e.rpe) parts.push(`RPE ${e.rpe}`)
  if (e.warmupSets) parts.push(`+${e.warmupSets} warm-up`)
  return parts.join(' · ')
}

function ExerciseLine({ exerciseId, detail, equipment, last }) {
  const lack = missingEquipment(exerciseId, equipment)
  const prev = last(exerciseId)
  return (
    <div className="block-ex">
      <div className="n"><ExerciseName exerciseId={exerciseId} className="" /></div>
      <div className="small muted">{detail}</div>
      {prev && <div className="tiny faint">Last: {summarizeSets(prev.sets)}</div>}
      {lack.length > 0 && <div className="tiny" style={{ color: 'var(--warn)' }}>Needs {lack.map(equipmentLabel).join(', ')}</div>}
    </div>
  )
}

function BlockCard({ block: b, index, count, estSec, open, readOnly, onToggle, equipment, last, onChange, onMove, onRemove, onRemoveExercise, onSwap }) {
  const exs = blockExercises(b)
  const unavailable = exs.some(e => !isAvailable(e.exerciseId, equipment))
  let lines
  if (b.type === 'interval') {
    lines = [<ExerciseLine key="i" exerciseId={b.exerciseId} equipment={equipment} last={() => null}
      detail={`${b.rounds} × ${fmtRest(b.workSec)} on / ${fmtRest(b.restSec)} off${b.target ? ` · ${b.target}` : ''}`} />]
  } else if (b.type === 'cardio') {
    lines = [<ExerciseLine key="c" exerciseId={b.exerciseId} equipment={equipment} last={() => null}
      detail={`${b.durationMin} min${b.target ? ` · ${b.target}` : ''}`} />]
  } else if (b.type === 'hold') {
    lines = b.items.map((it, i) => <ExerciseLine key={i} exerciseId={it.exerciseId} equipment={equipment} last={() => null}
      detail={`${fmtRest(it.holdSec)}${it.sides ? ' each side' : ''}`} />)
  } else {
    lines = b.exercises.map((e, i) => <ExerciseLine key={i} exerciseId={e.exerciseId} equipment={equipment} last={last}
      detail={prescription(b.type === 'single' ? e : { ...e, sets: null })} />)
  }
  const restLine = b.type === 'single'
    ? `Rest ${fmtRest(b.exercises[0]?.restSec ?? 90)}`
    : b.type === 'superset' || b.type === 'circuit'
      ? `${b.rounds} rounds · ${b.restBetweenSec ?? 15}s between · ${fmtRest(b.restSec ?? 90)} after round`
      : b.type === 'hold' ? `${b.rounds || 1} round${(b.rounds || 1) > 1 ? 's' : ''}` : null

  return (
    <div className={`block-card${open ? ' open' : ''}${unavailable ? ' warn' : ''}`}>
      <div className="block-head" role="button" tabIndex={0} onClick={onToggle} aria-expanded={open}
        onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onToggle() } }}>
        <span className="block-num">{index + 1}</span>
        <div className="grow stack tight" style={{ gap: 4 }}>
          {(b.label || GROUP_LABEL[b.type]) && <div className="block-group-label">{b.label || GROUP_LABEL[b.type]}</div>}
          {lines}
          {restLine && <div className="tiny faint">{restLine}</div>}
        </div>
        <span className="block-side" onClick={e => e.stopPropagation()} onKeyDown={e => e.stopPropagation()}>
          <span className="small faint tnum">{Math.round(estSec / 60)}′</span>
          {!readOnly && count > 1 && (
            <>
              <button type="button" className="move-btn" disabled={index === 0} aria-label="Move block up" onClick={() => onMove(-1)}>↑</button>
              <button type="button" className="move-btn" disabled={index === count - 1} aria-label="Move block down" onClick={() => onMove(1)}>↓</button>
            </>
          )}
        </span>
      </div>
      {open && (
        <div className="block-edit">
          <BlockEditor block={b} onChange={onChange} onSwap={onSwap} onRemoveExercise={onRemoveExercise} last={last} />
          <div className="row">
            <span className="grow" />
            <button className="btn small danger" onClick={onRemove}>Remove block</button>
          </div>
        </div>
      )}
    </div>
  )
}
