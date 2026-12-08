import { useEffect, useRef, useState } from 'react'
import { useStore } from '../lib/store.jsx'
import { useNow, useWakeLock } from '../lib/hooks.js'
import { cues, say, timedCues, unlockAudio } from '../lib/audio.js'
import { formatClock, formatDuration } from '../lib/dates.js'
import {
  NAG_EVERY_SEC, adjustStep, advance, autoAdvances, catchUp, currentStepDuration, dropLastSet, endEarly, goBack, restartStep, skipStep,
  lastDroppableSetIndex, lastPerformance, noteKey, noteTarget, overrunSec, pace, pause, resume, setExerciseNote, shortenRests,
  stepElapsedSec, summarizeSets, blockTitle, doFirst, doLast, movableBlockIds, postponableBlockId,
} from '../lib/engine.js'
import { blockExercises } from '../lib/adjust.js'
import { getExercise, loadStep, usesLoad } from '../lib/exercises.js'
import { loggedSets } from '../lib/liveEdit.js'
import { LoggedSets } from '../components/LoggedSets.jsx'
import { Sheet, Stepper, toast } from '../components/ui.jsx'
import WorkoutSummary from './WorkoutSummary.jsx'
import WorkoutOverview from './WorkoutOverview.jsx'
import { ExerciseInfoButton } from '../components/ExerciseInfo.jsx'

const BEHIND_PROMPT_SEC = 180 // ask again after falling this much further behind

export default function WorkoutFlow({ onMinimize, onDone }) {
  const { activeWorkout: w, set, records } = useStore()
  const now = useNow(250, !!w && !w.finishedAt)
  const fired = useRef(new Set())
  const [menu, setMenu] = useState(false)
  const [overview, setOverview] = useState(false)
  const [noteEdit, setNoteEdit] = useState(null)
  const [fixId, setFixId] = useState(null)
  const [taken, setTaken] = useState(false)
  useWakeLock(!!w && !w.finishedAt)

  const update = next => set({ activeWorkout: next })
  const fire = (key, fn) => {
    if (fired.current.has(key)) return
    fired.current.add(key)
    fn()
  }
  // Let a step's countdown beeps play again (after restart, back, or adding time).
  const rearm = stepId => {
    for (const k of [...fired.current]) if (k.startsWith(`${stepId}:`) && !k.endsWith(':start')) fired.current.delete(k)
  }

  // Drive the clock: auto-advance rests/holds, and play cues.
  useEffect(() => {
    if (!w || w.pausedAt || w.finishedAt) return
    const next = catchUp(w, now)
    if (next !== w) {
      const step = next.steps[next.index]
      fire(`${step?.id ?? 'end'}:start`, () => {
        if (!step) return cues.finish()
        if (step.kind === 'rest' || step.kind === 'transition') return timedCues.done()
        timedCues.go()
        if (step.kind === 'set') say(`${step.label}. ${describeTarget(step.target)}`)
        else say(step.label + (step.side ? `, ${step.side}` : ''))
      })
      update(next)
      return
    }
    const step = w.steps[w.index]
    if (!step) return
    const total = currentStepDuration(w)
    const remaining = total - stepElapsedSec(w, now)
    if (autoAdvances(step)) {
      if (step.kind !== 'timed' && total >= 30 && remaining <= 10 && remaining > 8) fire(`${step.id}:w10`, timedCues.warn)
      for (const n of [3, 2, 1]) if (remaining <= n && remaining > n - 1) fire(`${step.id}:t${n}`, timedCues.tick)
    } else if (step.kind === 'set') {
      const over = overrunSec(w, now)
      if (over > 0) fire(`${step.id}:nag${Math.floor(over / NAG_EVERY_SEC)}`, timedCues.nag)
    } else if (step.kind === 'cardio' && remaining <= 0) {
      fire(`${step.id}:end`, timedCues.done)
    }
  })

  if (!w) return null
  if (w.finishedAt) return <WorkoutSummary workout={w} onDone={onDone} />

  const step = w.steps[w.index]
  const p = pace(w, now)
  const total = currentStepDuration(w)
  const elapsed = stepElapsedSec(w, now)
  const remaining = Math.max(0, total - elapsed)
  const over = overrunSec(w, now)

  const done = result => {
    unlockAudio()
    // Logging work while paused means you're back at it: resume first.
    const t = Date.now()
    const next = advance(w.pausedAt ? resume(w, t) : w, t, result)
    const nextStep = next.steps[next.index]
    if (!nextStep) cues.finish()
    update(next)
  }
  const togglePause = () => { unlockAudio(); update(w.pausedAt ? resume(w, Date.now()) : pause(w, Date.now())) }
  const control = {
    back: () => { const next = goBack(w, Date.now()); rearm(next.steps[next.index]?.id); update(next) },
    restart: () => { rearm(step.id); update(restartStep(w, Date.now())) },
    skip: () => { unlockAudio(); update(skipStep(w, Date.now())) },
    adjust: sec => { if (sec > 0) rearm(step.id); update(adjustStep(w, Date.now(), sec)) },
  }

  const blockCount = new Set(w.steps.map(s => s.blockId)).size
  const behind = p.behindSec
  const showBehind = behind > (w.behindAnsweredSec || 0) + BEHIND_PROMPT_SEC && !w.pausedAt
  // Any answer closes the prompt. Kept with the workout, so minimizing doesn't bring it back.
  const answerBehind = (next, msg) => {
    update({ ...next, behindAnsweredSec: behind })
    if (msg) toast(msg)
  }
  const canDrop = lastDroppableSetIndex(w) >= 0
  const nextWork = w.steps.slice(w.index + 1).find(s => s.kind !== 'rest' && s.kind !== 'transition')
  // The block you're setting up or standing at, if another one can go first (machine taken).
  const takenId = postponableBlockId(w)
  const blockById = id => w.session.blocks.find(b => b.id === id)
  const exerciseNames = b => [...new Set(blockExercises(b).map(e => getExercise(e.exerciseId).name))].join(' · ')
  const putOff = (next, msg) => { unlockAudio(); update(next); setTaken(false); toast(msg) }

  const note = <NoteButton w={w} onOpen={(target, text) => setNoteEdit({ target, text, had: !!text })} />

  const tone = w.pausedAt ? '' : step.kind === 'set' && over > 0 ? 'over' : step.kind === 'rest' || step.kind === 'transition' ? 'rest' : step.kind === 'timed' ? 'timed' : ''

  return (
    <div className="fullscreen">
      <div className={`fullscreen-inner flow ${tone}`}>
        <div className="topbar" style={{ background: 'transparent', backdropFilter: 'none', WebkitBackdropFilter: 'none' }}>
          <button className="icon-btn" onClick={onMinimize} aria-label="Minimize">⌄</button>
          <div className="title">
            <div className="tiny faint" style={{ letterSpacing: 1, textTransform: 'uppercase' }}>Block {step.blockIndex + 1} of {blockCount}</div>
            <div className="ellipsis small">{w.name}</div>
          </div>
          <div className="row" style={{ gap: 8 }}>
            <button className="icon-btn" onClick={() => setOverview(true)} aria-label="Whole workout">
              <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true">
                <path d="M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01" />
              </svg>
            </button>
            <button className="icon-btn" onClick={() => setMenu(true)} aria-label="Workout menu">⋯</button>
          </div>
        </div>

        <PaceBar p={p} pausedAt={w.pausedAt} />

        {showBehind && (
          <div style={{ padding: '6px var(--gutter) 0' }}>
            <div className="callout bad stack tight">
              <div className="small"><b>{Math.round(behind / 60)} min behind.</b> Fix it:</div>
              <div className="row wrap">
                <button className="btn small" onClick={() => answerBehind(shortenRests(w), 'Rests shortened 25%')}>Shorten rests 25%</button>
                {canDrop && <button className="btn small" onClick={() => answerBehind(dropLastSet(w), 'Last set dropped')}>Drop last set</button>}
                <button className="btn small ghost" onClick={() => answerBehind(w)}>Ignore</button>
              </div>
            </div>
          </div>
        )}

        <div className="flow-main">
          {w.pausedAt && <div className="paused-pill">Paused · {formatDuration((now - w.pausedAt) / 1000)}</div>}
          {step.kind === 'set' ? (
            <SetView key={[step.id, step.exerciseId, step.edited?.reps, step.edited?.load].join(':')} w={w} step={step} elapsed={elapsed} over={over} records={records} onDone={done} note={note} />
          ) : step.kind === 'rest' || step.kind === 'transition' ? (
            <RestView step={step} remaining={remaining} total={total} next={nextWork} w={w} records={records} note={note} onFix={setFixId} />
          ) : step.kind === 'timed' ? (
            <TimedView step={step} remaining={remaining} total={total} note={note} />
          ) : (
            <CardioView key={step.id} step={step} label={w.session.blocks.find(b => b.id === step.blockId)?.label} elapsed={elapsed} total={total} onDone={done} note={note} />
          )}
        </div>
        {takenId && !w.pausedAt && (
          <div className="taken-row">
            <button type="button" className="btn small ghost" onClick={() => setTaken(true)}>Machine taken? Do another first</button>
          </div>
        )}
        <TimerControls countdown={step.kind !== 'set'} paused={!!w.pausedAt} remaining={total - elapsed}
          canBack={w.index > 0} skipLabel={step.kind === 'rest' || step.kind === 'transition' ? 'Go now' : 'Skip'}
          onToggle={togglePause} {...control} />
        <div style={{ height: 'calc(var(--safe-bottom) + 12px)' }} />
      </div>

      <Sheet open={menu} onClose={() => setMenu(false)}>
        <div className="stack">
          <h2>Workout</h2>
          <button className="btn block" onClick={() => { update(shortenRests(w)); setMenu(false) }}>Shorten remaining rests 25%</button>
          <button className="btn block" disabled={!canDrop} onClick={() => { update(dropLastSet(w)); setMenu(false) }}>Drop the last set</button>
          <button className="btn danger block" onClick={() => { update(endEarly(w, Date.now())); setMenu(false) }}>End workout now</button>
        </div>
      </Sheet>

      <Sheet open={taken && !!takenId} onClose={() => setTaken(false)}>
        {taken && takenId && (
          <div className="stack">
            <div>
              <h2>Machine taken?</h2>
              <div className="small muted">Pick what to do now. {blockTitle(blockById(takenId))} comes right after it.</div>
            </div>
            <div className="list">
              {movableBlockIds(w).filter(id => id !== takenId).map(id => {
                const b = blockById(id)
                const names = exerciseNames(b)
                return (
                  <button key={id} type="button" className="list-row"
                    onClick={() => putOff(doFirst(w, id, Date.now()), `${blockTitle(b)} now, ${blockTitle(blockById(takenId))} after`)}>
                    <div className="grow stack tight" style={{ minWidth: 0, gap: 2, textAlign: 'left' }}>
                      <span className="bold ellipsis">{blockTitle(b)}</span>
                      {names && names !== blockTitle(b) && <span className="tiny faint ellipsis">{names}</span>}
                    </div>
                    <span className="btn small">Do now</span>
                  </button>
                )
              })}
            </div>
            <button type="button" className="btn block" onClick={() => putOff(doLast(w, Date.now()), `${blockTitle(blockById(takenId))} moved to the end`)}>
              Do {blockTitle(blockById(takenId))} at the end
            </button>
          </div>
        )}
      </Sheet>

      <Sheet open={overview} onClose={() => setOverview(false)}>
        {overview && <WorkoutOverview w={w} update={update} records={records} />}
      </Sheet>
      <Sheet open={!!fixId} onClose={() => setFixId(null)}>
        {fixId && (
          <div className="stack">
            <div>
              <h2>Fix a set</h2>
              <div className="small muted">Tap the number to type it.</div>
            </div>
            <LoggedSets key={fixId} w={w} update={update} openId={fixId}
              filter={s => s.blockId === w.steps.find(x => x.id === fixId)?.blockId} />
            <button className="btn primary block" onClick={() => setFixId(null)}>Done</button>
          </div>
        )}
      </Sheet>
      <NoteSheet edit={noteEdit} setEdit={setNoteEdit}
        onSave={(target, text) => update(setExerciseNote(w, target.blockId, target.exerciseId, text))} />
    </div>
  )
}

/** Chip for a quick note on the exercise you're doing, or the one you just finished while resting. */
function NoteButton({ w, onOpen }) {
  const target = noteTarget(w)
  if (!target) return null
  const text = w.exerciseNotes?.[noteKey(target.blockId, target.exerciseId)] || ''
  const current = w.steps[w.index] === target
  return (
    <button type="button" className={`chip note-chip${text ? ' on' : ''}`} onClick={() => onOpen(target, text)}>
      <span aria-hidden="true">✎</span>
      <span className="ellipsis">{text || (current ? 'Add note' : `Note on ${getExercise(target.exerciseId).name}`)}</span>
    </button>
  )
}

/** Editor for one exercise note. Lives above the step views, so a rest running out doesn't close it. */
function NoteSheet({ edit, setEdit, onSave }) {
  const save = () => { onSave(edit.target, edit.text.trim()); setEdit(null) }
  return (
    <Sheet open={!!edit} onClose={save}>
      {edit && (
        <div className="stack">
          <div>
            <h2>Note: {getExercise(edit.target.exerciseId).name}</h2>
            <div className="small muted">Pain, form, weight choice — the coach reads it.</div>
          </div>
          <textarea autoFocus rows={3} value={edit.text} onChange={e => setEdit({ ...edit, text: e.target.value })}
            placeholder="e.g. Left knee cranky on the way down" />
          <div className="row">
            {edit.had && <button className="btn ghost" onClick={() => { onSave(edit.target, ''); setEdit(null) }}>Delete</button>}
            <button className="btn primary grow" onClick={save}>Save note</button>
          </div>
        </div>
      )}
    </Sheet>
  )
}

function describeTarget(t) {
  if (!t) return ''
  return `${t.reps} reps${t.load ? ` at ${t.load} kilos` : ''}`
}

function PaceBar({ p, pausedAt }) {
  const b = p.behindSec
  const status = Math.abs(b) < 60 ? ['On pace', 'ahead']
    : b < 0 ? [`${Math.round(-b / 60)} min ahead`, 'ahead']
      : [`${Math.round(b / 60)} min behind`, b > 300 ? 'way-behind' : 'behind']
  return (
    <div className="pace">
      <div className="pace-track"><div className="pace-fill" style={{ width: `${Math.round(p.progress * 100)}%` }} /></div>
      <div className="pace-line">
        <span>{formatDuration(p.elapsedSec)}</span>
        <span className={`pace-status ${pausedAt ? '' : status[1]}`}>{pausedAt ? 'Paused' : status[0]}</span>
        <span>done ~{formatClock(p.projectedEndMs)}</span>
      </div>
    </div>
  )
}

function SetDots({ step }) {
  return (
    <div className="set-dots" aria-label={`Set ${step.setNo} of ${step.setsTotal}`}>
      {Array.from({ length: step.setsTotal }, (_, i) => (
        <span key={i} className={i + 1 < step.setNo ? 'done' : i + 1 === step.setNo ? 'now' : ''} />
      ))}
    </div>
  )
}

/** Value to pre-fill: what you just did this workout, else the target, else last time. */
function initialValues(w, step, records) {
  const earlier = w.steps.slice(0, w.index).reverse()
    .find(s => s.kind === 'set' && s.exerciseId === step.exerciseId && !!s.warmup === !!step.warmup &&
      w.results[s.id] && !w.results[s.id].skipped)
  const prev = earlier && w.results[earlier.id]
  const last = lastPerformance(step.exerciseId, records)
  const targetReps = typeof step.target.reps === 'number' ? step.target.reps : parseInt(String(step.target.reps).match(/\d+/)?.[0] || '10', 10)
  // A target changed mid-workout after that set wins over repeating it.
  const keep = field => prev && (prev.endedAt ?? 0) > (step.edited?.[field] ?? 0)
  return {
    reps: (keep('reps') ? prev.reps : null) ?? targetReps,
    load: (keep('load') ? prev.load : null) ?? step.target.load ?? (step.warmup ? null : last?.sets?.at(-1)?.load) ??
      (getExercise(step.exerciseId).equipment.includes('barbell') ? 20 : 0),
  }
}

function SetView({ w, step, elapsed, over, records, onDone, note }) {
  const [vals, setVals] = useState(() => initialValues(w, step, records))
  const weighted = usesLoad(step.exerciseId) || step.target.load
  const last = lastPerformance(step.exerciseId, records)
  const block = w.session.blocks.find(b => b.id === step.blockId)
  const grouped = block && (block.type === 'superset' || block.type === 'circuit')
  const kicker = step.warmup
    ? `Warm-up ${step.setNo} of ${step.setsTotal}`
    : grouped
    ? `Round ${step.setNo} of ${step.setsTotal} · ${String.fromCharCode(65 + step.blockIndex % 26)}${step.exIndex + 1}`
    : `Set ${step.setNo} of ${step.setsTotal}`
  const sideNote = step.side ? ` · ${step.side} side` : ''

  return (
    <>
      <div className="stack tight">
        <div className="flow-kicker">{kicker}{sideNote}</div>
        <div className="flow-name">{step.label}<ExerciseInfoButton exerciseId={step.exerciseId} size="lg" /></div>
        <div className="flow-target">
          Target: <b style={{ color: 'var(--text)' }}>{step.target.reps} reps{step.side ? ' this side' : ''}</b>
          {step.target.load ? ` @ ${step.target.load} kg` : ''}{step.target.rpe ? ` · RPE ${step.target.rpe}` : ''}
        </div>
        {last && <div className="flow-last">Last time: {summarizeSets(last.sets)}</div>}
        <SetDots step={step} />
        <div className="note-slot">{note}</div>
      </div>

      <div className="log-grid">
        <div className="stack tight" style={{ alignItems: 'center' }}>
          <div className="field-label">Reps</div>
          <Stepper big label="reps" value={vals.reps} min={0} max={100} onChange={reps => setVals({ ...vals, reps })} />
        </div>
        {weighted ? (
          <div className="stack tight" style={{ alignItems: 'center' }}>
            <div className="field-label">Load (kg)</div>
            <Stepper big label="load" value={vals.load} min={0} max={500} step={loadStep(step.exerciseId)} decimal
              format={v => (v ? v : '—')} onChange={load => setVals({ ...vals, load })} />
          </div>
        ) : null}
      </div>

      <div className="stack tight">
        {over > 0 ? (
          <div className="flow-overline bad tnum">+{formatDuration(over)} over — finish the set</div>
        ) : (
          <div className="center small faint tnum">Set time {formatDuration(elapsed)} / {formatDuration(step.expectedSec)}</div>
        )}
        <button className="btn good block big" onClick={() => onDone({ reps: vals.reps, load: weighted ? vals.load || null : null })}>
          Done ✓
        </button>
      </div>
    </>
  )
}

function Ring({ fraction, children, color = 'var(--info)' }) {
  const r = 104
  const c = 2 * Math.PI * r
  return (
    <div className="ring">
      <svg viewBox="0 0 230 230" aria-hidden="true">
        <circle cx="115" cy="115" r={r} stroke="var(--surface-3)" strokeWidth="10" fill="none" />
        <circle cx="115" cy="115" r={r} stroke={color} strokeWidth="10" fill="none" strokeLinecap="round"
          strokeDasharray={c} strokeDashoffset={c * (1 - Math.max(0, Math.min(1, fraction)))}
          style={{ transition: 'stroke-dashoffset 0.25s linear' }} />
      </svg>
      <div className="inner">{children}</div>
    </div>
  )
}

function NextCard({ next, w, records }) {
  if (!next) return <div className="flow-next center bold">Last one done after this. Finish strong.</div>
  const last = next.kind === 'set' ? lastPerformance(next.exerciseId, records) : null
  const block = w.session.blocks.find(b => b.id === next.blockId)
  return (
    <div className="flow-next">
      <div className="eyebrow">Next</div>
      <div className="bold" style={{ fontSize: 20 }}>{next.label}{next.side ? ` — ${next.side}` : ''}{next.exerciseId && <ExerciseInfoButton exerciseId={next.exerciseId} />}</div>
      <div className="small muted">
        {next.kind === 'set'
          ? `${next.warmup ? `Warm-up ${next.setNo}/${next.setsTotal} · ` : block?.type === 'single' ? `Set ${next.setNo}/${next.setsTotal} · ` : ''}${next.target.reps} reps${next.target.load ? ` @ ${next.target.load} kg` : ''}`
          : next.kind === 'cardio' ? `${Math.round(next.durationSec / 60)} min · ${next.target}`
            : `${formatDuration(next.durationSec)} · ${next.target}`}
      </div>
      {last && <div className="tiny faint">Last time: {summarizeSets(last.sets)}</div>}
    </div>
  )
}

function RestView({ step, remaining, total, next, w, records, note, onFix }) {
  const warn = remaining <= 10
  const lastSet = loggedSets(w).at(-1)
  const done = lastSet && w.results[lastSet.id]
  return (
    <>
      <div className="flow-kicker">{step.kind === 'transition' ? 'Set up next station' : step.label === 'Switch' || step.label === 'Switch sides' ? step.label : 'Rest'}</div>
      <Ring fraction={remaining / total} color={warn ? 'var(--warn)' : 'var(--info)'}>
        <div className={`flow-timer small tnum${warn ? ' warn' : ''}`}>{formatDuration(Math.ceil(remaining))}</div>
        <div className="tiny faint">of {formatDuration(total)}</div>
      </Ring>
      {done && (
        <button type="button" className="chip fix-chip" onClick={() => onFix(lastSet.id)}>
          <span className="ellipsis">{done.skipped ? 'Skipped' : 'Just done'}: {lastSet.label}{done.skipped ? '' : ` · ${done.reps}${done.load ? ` × ${done.load} kg` : ' reps'}`}</span>
          <span aria-hidden="true">✎</span><span className="faint">Fix</span>
        </button>
      )}
      <NextCard next={next} w={w} records={records} />
      <div className="note-slot">{note}</div>
    </>
  )
}

function TimedView({ step, remaining, total, note }) {
  return (
    <>
      <div className="stack tight">
        <div className="flow-kicker">{step.setsTotal > 1 ? `Round ${step.setNo} of ${step.setsTotal}` : 'Hold'}{step.side ? ` · ${step.side}` : ''}</div>
        <div className="flow-name">{step.label}<ExerciseInfoButton exerciseId={step.exerciseId} size="lg" /></div>
        <div className="flow-target">{step.target}</div>
        <div className="note-slot">{note}</div>
      </div>
      <Ring fraction={remaining / total} color="var(--accent)">
        <div className="flow-timer small tnum">{formatDuration(Math.ceil(remaining))}</div>
      </Ring>
    </>
  )
}

function CardioView({ step, label, elapsed, total, onDone, note }) {
  const [distance, setDistance] = useState('')
  const [hr, setHr] = useState('')
  const left = total - elapsed
  return (
    <>
      <div className="stack tight">
        <div className="flow-kicker">{label || 'Cardio'} · {Math.round(total / 60)} min</div>
        <div className="flow-name">{getExercise(step.exerciseId).name}<ExerciseInfoButton exerciseId={step.exerciseId} size="lg" /></div>
        {step.target && <div className="flow-target">{step.target}</div>}
        <div className="note-slot">{note}</div>
      </div>
      <div className={`flow-timer tnum`} style={{ color: left <= 0 ? 'var(--good)' : undefined }}>
        {left > 0 ? formatDuration(Math.ceil(left)) : `+${formatDuration(-left)}`}
      </div>
      <div className="center small faint">{left > 0 ? 'remaining' : 'Time\'s up — log it and move on'}</div>
      <div className="row">
        <input inputMode="decimal" placeholder="Distance km" value={distance} onChange={e => setDistance(e.target.value.replace(',', '.'))} />
        <input inputMode="numeric" placeholder="Avg HR" value={hr} onChange={e => setHr(e.target.value)} />
      </div>
      <button className="btn good block big" onClick={() => onDone({ distanceKm: distance ? Number(distance) : null, avgHr: hr ? Number(hr) : null })}>
        Done ✓
      </button>
    </>
  )
}

const ICON = {
  back: <path d="M6 5v14M19 5 9 12l10 7z" />,
  next: <path d="M18 5v14M5 5l10 7-10 7z" />,
  restart: <path d="M4 12a8 8 0 1 0 2.3-5.6M4 4v4.5h4.5" />,
  play: <path d="M7 4.5v15l12.5-7.5z" />,
  pause: <path d="M8 5v14M16 5v14" />,
}

function CtlButton({ icon, label, big, ...props }) {
  return (
    <button type="button" className={`tbtn${big ? ' big' : ''}`} aria-label={label} {...props}>
      <svg viewBox="0 0 24 24" fill={icon === 'play' ? 'currentColor' : 'none'} stroke="currentColor"
        strokeWidth={icon === 'pause' ? 3.2 : 2.2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{ICON[icon]}</svg>
      <span>{label}</span>
    </button>
  )
}

/** Transport bar under every step; the ±seconds row only on steps with a countdown. */
function TimerControls({ countdown, paused, remaining, canBack, skipLabel, onToggle, back, restart, skip, adjust }) {
  return (
    <div className="timer-ctl">
      {countdown && (
        <div className="adj-row">
          {[-10, -5, 5, 10].map(d => (
            <button key={d} type="button" className="btn small outline tnum" disabled={d < 0 && remaining <= 0}
              onClick={() => adjust(d)} aria-label={`${d > 0 ? 'Add' : 'Take off'} ${Math.abs(d)} seconds`}>
              {d > 0 ? `+${d}` : `−${-d}`}s
            </button>
          ))}
        </div>
      )}
      <div className="transport">
        <CtlButton icon="back" label="Back" disabled={!canBack} onClick={back} />
        <CtlButton icon="restart" label="Restart" disabled={!countdown} onClick={restart} />
        <CtlButton icon={paused ? 'play' : 'pause'} label={paused ? 'Start' : 'Pause'} big onClick={onToggle} />
        <CtlButton icon="next" label={skipLabel} onClick={skip} />
      </div>
    </div>
  )
}
