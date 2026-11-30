import { useEffect, useState } from 'react'
import { useStore } from '../lib/store.jsx'
import { configureCues, stopTrack, syncTrack } from '../lib/audio.js'
import { pause, resume } from '../lib/engine.js'

/** Keeps the background sound track in step with the workout, also while the workout is minimized. */
export default function WorkoutAudio() {
  const { activeWorkout: w, settings, set } = useStore()
  const [tick, setTick] = useState(0)

  useEffect(() => {
    configureCues(settings) // before syncing: the store's own effect runs after this one
    const refresh = () => setTick(n => n + 1)
    syncTrack(w, {
      title: w?.steps[w.index]?.label ?? '',
      onEnd: refresh,
      onToggle: () => set(prev => {
        const a = prev.activeWorkout
        return a && !a.finishedAt ? { activeWorkout: a.pausedAt ? resume(a, Date.now()) : pause(a, Date.now()) } : {}
      }),
    })
    // A call or another app may have stopped the track while we were away.
    const onVisible = () => { if (document.visibilityState === 'visible') refresh() }
    document.addEventListener('visibilitychange', onVisible)
    return () => document.removeEventListener('visibilitychange', onVisible)
  }, [w, settings, set, tick])

  useEffect(() => stopTrack, [])
  return null
}
