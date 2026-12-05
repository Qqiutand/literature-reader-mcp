import { useEffect, useRef, useState } from 'react'

/** Load only when the reader approaches the edge, keeping server-side pagination intact. */
export default function AutoContinue({
  cursorKey,
  onLoad,
  direction = 'down',
}: {
  cursorKey: string
  onLoad: (signal: AbortSignal) => Promise<void>
  direction?: 'down' | 'up'
}) {
  const sentinel = useRef<HTMLDivElement>(null)
  const load = useRef(onLoad)
  load.current = onLoad
  const retry = useRef<() => void>(() => {})
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    const node = sentinel.current
    if (!node) return
    const controller = new AbortController()
    let pending = false,
      failed = false
    setLoading(false)
    setError('')
    async function run() {
      if (pending || failed || controller.signal.aborted) return
      pending = true
      setLoading(true)
      try {
        await load.current(controller.signal)
      } catch (e) {
        if (!controller.signal.aborted) {
          failed = true
          setError((e as Error).message || (direction === 'up' ? '前面内容加载失败' : '后续内容加载失败'))
        }
      } finally {
        pending = false
        if (!controller.signal.aborted) setLoading(false)
      }
    }
    retry.current = () => {
      failed = false
      setError('')
      void run()
    }
    let root = node.parentElement
    while (root && !/(auto|scroll)/.test(getComputedStyle(root).overflowY)) root = root.parentElement
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) void run()
      },
      { root, rootMargin: direction === 'up' ? '320px 0px 0px 0px' : '0px 0px 320px 0px' },
    )
    observer.observe(node)
    return () => {
      controller.abort()
      observer.disconnect()
    }
  }, [cursorKey, direction])

  return (
    <div ref={sentinel} className="auto-continue" aria-live="polite">
      {error ? (
        <>
          <span>{error}</span> <button onClick={() => retry.current()}>重试加载</button>
        </>
      ) : loading ? (
        direction === 'up' ? (
          '正在加载前面内容…'
        ) : (
          '正在加载后续内容…'
        )
      ) : null}
    </div>
  )
}
