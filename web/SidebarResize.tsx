import { useEffect, useRef, useState } from 'react'

export const sidebarWidthStorageKey = 'literature-reader:sidebar-width:v1'

export function defaultSidebarWidth(viewportWidth: number) {
  if (viewportWidth <= 570) return 165
  if (viewportWidth <= 820) return 185
  if (viewportWidth <= 1100) return 205
  return viewportWidth >= 1600 ? 252 : 236
}

export function sidebarWidthLimits(viewportWidth: number) {
  return { min: 200, max: Math.max(200, Math.min(600, viewportWidth - 420)) }
}

export function clampSidebarWidth(width: number, viewportWidth: number) {
  const { min, max } = sidebarWidthLimits(viewportWidth)
  return Math.round(
    Math.min(max, Math.max(min, Number.isFinite(width) ? width : defaultSidebarWidth(viewportWidth))),
  )
}

export function readSidebarWidth(): number | undefined {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(sidebarWidthStorageKey) ?? 'null')
    return typeof saved === 'number' && Number.isFinite(saved) && saved > 0 ? saved : undefined
  } catch {
    return undefined
  }
}

export function useSidebarWidth() {
  const [preferredWidth, setPreferredWidth] = useState(readSidebarWidth),
    [viewportWidth, setViewportWidth] = useState(() =>
      typeof window === 'undefined' ? 1280 : window.innerWidth,
    )
  useEffect(() => {
    const onResize = () => setViewportWidth(window.innerWidth)
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])
  useEffect(() => {
    try {
      if (preferredWidth === undefined) localStorage.removeItem(sidebarWidthStorageKey)
      else localStorage.setItem(sidebarWidthStorageKey, JSON.stringify(preferredWidth))
    } catch {
      // Resizing remains usable with blocked/full browser storage.
    }
  }, [preferredWidth])
  return {
    ...sidebarWidthLimits(viewportWidth),
    width:
      viewportWidth <= 820
        ? defaultSidebarWidth(viewportWidth)
        : clampSidebarWidth(preferredWidth ?? defaultSidebarWidth(viewportWidth), viewportWidth),
    resizable: viewportWidth > 820,
    onResize: (width: number) => setPreferredWidth(clampSidebarWidth(width, viewportWidth)),
    onReset: () => setPreferredWidth(undefined),
  }
}

export function SidebarResizeHandle({
  width,
  min,
  max,
  onResize,
  onReset,
}: {
  width: number
  min: number
  max: number
  onResize: (width: number) => void
  onReset: () => void
}) {
  const drag = useRef<{ pointerId: number; x: number; width: number } | null>(null),
    [dragging, setDragging] = useState(false)
  const finish = () => {
    drag.current = null
    setDragging(false)
  }
  return (
    <div
      className={'sidebar-resizer' + (dragging ? ' dragging' : '')}
      role="separator"
      aria-label="调整侧栏宽度"
      aria-orientation="vertical"
      aria-controls="library-sidebar"
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={width}
      aria-valuetext={`${width} 像素`}
      tabIndex={0}
      title="拖动调整侧栏宽度；双击恢复默认；也可用左右方向键调整"
      onDoubleClick={onReset}
      onKeyDown={(e) => {
        const step = e.shiftKey ? 40 : 16
        let next: number
        if (e.key === 'ArrowLeft') next = width - step
        else if (e.key === 'ArrowRight') next = width + step
        else if (e.key === 'Home') next = min
        else if (e.key === 'End') next = max
        else if (e.key === 'Enter') {
          e.preventDefault()
          onReset()
          return
        } else return
        e.preventDefault()
        onResize(Math.min(max, Math.max(min, next)))
      }}
      onPointerDown={(e) => {
        if (e.button !== 0 || drag.current) return
        e.preventDefault()
        e.currentTarget.focus()
        drag.current = { pointerId: e.pointerId, x: e.clientX, width }
        e.currentTarget.setPointerCapture(e.pointerId)
        setDragging(true)
      }}
      onPointerMove={(e) => {
        if (drag.current?.pointerId === e.pointerId) {
          onResize(Math.min(max, Math.max(min, drag.current.width + e.clientX - drag.current.x)))
        }
      }}
      onPointerUp={(e) => {
        if (drag.current?.pointerId !== e.pointerId) return
        onResize(Math.min(max, Math.max(min, drag.current.width + e.clientX - drag.current.x)))
        finish()
        if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId)
      }}
      onPointerCancel={finish}
      onLostPointerCapture={finish}
    >
      {dragging && <div className="sidebar-resize-shield" aria-hidden="true" />}
    </div>
  )
}
