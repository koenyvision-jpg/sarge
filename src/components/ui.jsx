/* eslint-disable react-refresh/only-export-components */
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

const CLOSE_DRAG_PX = 110
const FLICK_PX_PER_MS = 0.5

/**
 * Swipe a sheet down to close it. Takes over only when the sheet is scrolled to the top (or the
 * swipe starts on the grabber), so scrolling the content still works.
 */
function useSwipeDown(open, onClose) {
  const sheet = useRef(null)
  const close = useRef(onClose)
  useEffect(() => { close.current = onClose })
  useEffect(() => {
    const el = sheet.current
    if (!open || !el) return
    let g = null
    let timer = null
    const place = (y, animate) => {
      el.style.transition = animate ? 'transform 0.2s ease-out' : 'none'
      el.style.transform = y ? `translateY(${y}px)` : ''
    }
    const down = e => {
      g = null
      if (e.touches.length !== 1 || !close.current) return
      if (e.target.closest('input, textarea, select, .drag-handle')) return
      const grab = !!e.target.closest('.grabber')
      if (!grab && el.scrollTop > 0) return
      const t = e.touches[0]
      g = { x: t.clientX, y: t.clientY, at: e.timeStamp, dy: 0, on: false }
    }
    const move = e => {
      if (!g) return
      const t = e.touches[0]
      const dx = t.clientX - g.x, dy = t.clientY - g.y
      if (!g.on) {
        if (Math.abs(dx) < 6 && Math.abs(dy) < 6) return
        if (dy <= 0 || Math.abs(dx) > dy) { g = null; return }
        g.on = true
        // The entry animation would otherwise override the transform.
        el.style.animation = 'none'
      }
      e.preventDefault()
      g.dy = Math.max(0, dy)
      place(g.dy, false)
    }
    const up = e => {
      if (!g?.on) { g = null; return }
      const speed = g.dy / Math.max(1, e.timeStamp - g.at)
      const shut = e.type === 'touchend' && (g.dy > CLOSE_DRAG_PX || (g.dy > 30 && speed > FLICK_PX_PER_MS))
      g = null
      if (!shut) return place(0, true)
      place(el.offsetHeight, true)
      timer = setTimeout(() => { close.current?.() }, 180)
    }
    el.addEventListener('touchstart', down, { passive: true })
    el.addEventListener('touchmove', move, { passive: false })
    el.addEventListener('touchend', up)
    el.addEventListener('touchcancel', up)
    return () => {
      clearTimeout(timer)
      el.removeEventListener('touchstart', down)
      el.removeEventListener('touchmove', move)
      el.removeEventListener('touchend', up)
      el.removeEventListener('touchcancel', up)
    }
  }, [open])
  return sheet
}

export function Sheet({ open, onClose, children, dismissable = true }) {
  const sheet = useSwipeDown(open, dismissable ? onClose : null)
  useEffect(() => {
    if (!open) return
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => { document.body.style.overflow = prev }
  }, [open])
  if (!open) return null
  // On <body>, so a sheet opened from inside another sheet isn't trapped in it.
  return createPortal(
    <div className="backdrop" onClick={e => { e.stopPropagation(); if (dismissable) onClose() }}>
      <div ref={sheet} className="sheet" role="dialog" aria-modal="true" onClick={e => e.stopPropagation()}>
        <div className="grabber" />
        {children}
      </div>
    </div>,
    document.body,
  )
}

/** Tap − / +, or tap the number to type it. `typing={false}` for values that aren't plain numbers (times). */
export function Stepper({ value, onChange, step = 1, min = 0, max = 9999, format = v => v, big = false, label, decimal = false, typing = true }) {
  const [text, setText] = useState(null) // not null: typing
  const round = v => (decimal ? Math.round(v * 100) / 100 : Math.round(v))
  const clamp = v => Math.min(max, Math.max(min, Math.round(v * 100) / 100))
  const bump = d => { setText(null); onChange(clamp((value || 0) + d)) }
  const read = t => {
    const v = Number(t.trim().replace(',', '.'))
    return t.trim() !== '' && Number.isFinite(v) ? round(v) : null
  }
  // Every keystroke counts, so tapping Done straight after typing logs what you see.
  const type = t => {
    setText(t)
    const v = read(t)
    if (v != null && v >= min && v <= max) onChange(v)
  }
  const finish = () => {
    const v = read(text ?? '')
    if (v != null && clamp(v) !== value) onChange(clamp(v))
    setText(null)
  }
  return (
    <div className={`stepper${big ? ' big' : ''}`} aria-label={label}>
      <button type="button" aria-label={`Decrease ${label || ''}`} onClick={() => bump(-step)}>−</button>
      {text != null ? (
        <input className="val" autoFocus inputMode={decimal ? 'decimal' : 'numeric'} enterKeyHint="done" aria-label={`Type ${label || 'value'}`}
          value={text} onChange={e => type(e.target.value)} onBlur={finish} onFocus={e => e.target.select()}
          onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur() }} />
      ) : typing ? (
        <button type="button" className="val typable" aria-label={`Type ${label || 'value'}`} onClick={() => setText(value ? String(value) : '')}>{format(value)}</button>
      ) : <div className="val">{format(value)}</div>}
      <button type="button" aria-label={`Increase ${label || ''}`} onClick={() => bump(step)}>+</button>
    </div>
  )
}

export function Scale({ value, onChange, label }) {
  return (
    <div className="scale" role="radiogroup" aria-label={label}>
      {[1, 2, 3, 4, 5].map(n => (
        <button key={n} type="button" role="radio" aria-checked={value === n} className={value === n ? 'on' : ''} onClick={() => onChange(n)}>
          {n}
        </button>
      ))}
    </div>
  )
}

let toastSetter = null
export function toast(msg) { toastSetter?.(msg) }
export function ToastHost() {
  const [msg, setMsg] = useState(null)
  useEffect(() => {
    toastSetter = setMsg
    return () => { toastSetter = null }
  }, [])
  useEffect(() => {
    if (!msg) return
    const t = setTimeout(() => setMsg(null), 2400)
    return () => clearTimeout(t)
  }, [msg])
  return msg ? <div className="toast" role="status">{msg}</div> : null
}

const ICONS = {
  today: <path d="M4 10.5 12 4l8 6.5V20a1 1 0 0 1-1 1h-5v-6h-4v6H5a1 1 0 0 1-1-1z" />,
  coach: <path d="M4 5h16v11H9l-5 4zM8 9h8M8 12h5" />,
  plan: <path d="M4 6h16v14H4zM4 10h16M9 3v4M15 3v4M8 14h3M8 17h6" />,
  progress: <path d="M4 20V10M10 20V4M16 20v-7M22 20H2" />,
  settings: <path d="M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" />,
}

export function Icon({ name }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {ICONS[name]}
    </svg>
  )
}

const TABS = [
  ['today', 'Today'],
  ['coach', 'Coach'],
  ['plan', 'Plan'],
  ['progress', 'Progress'],
  ['settings', 'Settings'],
]

export function BottomNav({ tab, onChange, pips = {} }) {
  return (
    <nav className="nav">
      {TABS.map(([id, label]) => (
        <button key={id} className={tab === id ? 'on' : ''} onClick={() => onChange(id)} aria-current={tab === id ? 'page' : undefined}>
          <Icon name={id} />
          {label}
          {pips[id] && <span className="pip" />}
        </button>
      ))}
    </nav>
  )
}
