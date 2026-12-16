import React, { useLayoutEffect, useRef, useState } from 'react'
import './Workspace.css'

const MIN_WIDTH = 160
const MAX_WIDTH = 600
const KEY_STEP = 16
const CENTER_SPACE = 280

export function ResizeHandle({ side, t }) {
  const handle = useRef(null)
  const drag = useRef(null)
  const [width, setWidth] = useState(null)
  const direction = side === 'right' ? -1 : 1
  const label = side === 'right'
    ? t?.('調整右側欄寬度', 'Resize right sidebar') ?? 'Resize right sidebar'
    : t?.('調整左側欄寬度', 'Resize left sidebar') ?? 'Resize left sidebar'

  function sidebarWidth() {
    return Math.round(handle.current.parentElement.getBoundingClientRect().width)
  }

  function resize(value) {
    const max = Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, window.innerWidth - CENTER_SPACE))
    const next = Math.min(max, Math.max(MIN_WIDTH, Math.round(value)))
    document.documentElement.style.setProperty(`--${side}-width`, `${next}px`)
    setWidth(sidebarWidth())
  }

  useLayoutEffect(() => {
    const sidebar = handle.current.parentElement
    setWidth(sidebarWidth())
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => setWidth(sidebarWidth()))
    observer.observe(sidebar)
    return () => observer.disconnect()
  }, [])

  return <div ref={handle} className={`workspace-resize workspace-resize-${side}`}
    role="separator" tabIndex={0} aria-label={label} aria-orientation="vertical"
    aria-valuemin={MIN_WIDTH} aria-valuemax={MAX_WIDTH} aria-valuenow={width ?? undefined}
    onPointerDown={event => {
      if (event.button !== 0 || !event.isPrimary) return
      drag.current = { pointerId: event.pointerId, x: event.clientX, width: sidebarWidth() }
      event.currentTarget.setPointerCapture(event.pointerId)
      event.currentTarget.focus()
      event.preventDefault()
    }}
    onPointerMove={event => {
      const start = drag.current
      if (start?.pointerId === event.pointerId) resize(start.width + direction * (event.clientX - start.x))
    }}
    onLostPointerCapture={() => { drag.current = null }}
    onKeyDown={event => {
      let next
      switch (event.key) {
        case 'ArrowLeft': next = sidebarWidth() - direction * KEY_STEP; break
        case 'ArrowRight': next = sidebarWidth() + direction * KEY_STEP; break
        case 'Home': next = MIN_WIDTH; break
        case 'End': next = MAX_WIDTH; break
        default: return
      }
      event.preventDefault()
      resize(next)
    }} />
}
