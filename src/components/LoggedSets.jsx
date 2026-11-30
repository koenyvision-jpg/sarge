import { useState } from 'react'
import { getExercise, loadStep, usesLoad } from '../lib/exercises.js'
import { editResult, loggedSets } from '../lib/liveEdit.js'
import { Stepper } from './ui.jsx'

const setText = r => (r.skipped ? 'Skipped' : r.load ? `${r.reps} × ${r.load} kg` : `${r.reps} reps`)

/** Sets already done; tap one to correct its reps or weight. */
export function LoggedSets({ w, update, filter, showName = true, openId = null }) {
  const [open, setOpen] = useState(openId)
  const sets = loggedSets(w, filter)
  if (!sets.length) return null
  return (
    <div className="logged">
      {sets.map(s => {
        const r = w.results[s.id]
        const title = `${showName ? `${getExercise(s.exerciseId).name} · ` : ''}${s.warmup ? 'Warm-up' : 'Set'} ${s.setNo}${s.side ? ` · ${s.side}` : ''}`
        const isOpen = open === s.id
        const weighted = usesLoad(s.exerciseId) || s.target?.load || r.load
        const set = patch => update(editResult(w, s.id, patch))
        return (
          <div key={s.id} className="logged-set">
            <button type="button" className="logged-head" aria-expanded={isOpen} onClick={() => setOpen(isOpen ? null : s.id)}>
              <span className="grow small ellipsis">{title}</span>
              <span className={`small bold tnum${r.skipped ? ' faint' : ''}`}>{setText(r)}</span>
              <span className="faint" aria-hidden="true">✎</span>
            </button>
            {isOpen && (
              <div className="stack tight" style={{ padding: '4px 0 10px' }}>
                <div className="edit-row"><span className="small bold">Reps</span>
                  <Stepper label="reps" value={r.skipped ? 0 : r.reps} min={0} max={100} onChange={reps => set({ reps })} /></div>
                {weighted ? (
                  <div className="edit-row"><span className="small bold">Load (kg)</span>
                    <Stepper label="load" value={r.load ?? 0} min={0} max={500} step={loadStep(s.exerciseId)} decimal
                      format={v => v || '—'} onChange={load => set({ load: load || null })} /></div>
                ) : null}
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
}
