import { useEffect, useRef, useState } from 'react'

export const PDF_BACK_PAGES = 2
export const PDF_AHEAD_PAGES = 10
const ZOOM_STEPS = [0.8, 1, 1.25, 1.5, 1.8] as const
const PAGE_GAP = 14
const TOP_PAD = 14

/**
 * Detects whether the current browser can render PDFs inline inside an `<iframe>`.
 * Returns `true` during SSR (`typeof window === 'undefined'`) so server-rendered markup
 * keeps native PDF iframe links intact, and `false` on mobile Chromium / Android tablets.
 */
export function canEmbedNativePdf(uaOverride?: string, pdfViewerEnabledOverride?: boolean): boolean {
  if (uaOverride === undefined && pdfViewerEnabledOverride === undefined) {
    if (typeof window === 'undefined' || typeof document === 'undefined') return true
  }
  const ua = uaOverride ?? (typeof navigator !== 'undefined' ? navigator.userAgent || '' : '')
  if (/\b(Android|iPhone|iPad|iPod|Mobile)\b/i.test(ua)) return false
  if (
    uaOverride === undefined &&
    typeof navigator !== 'undefined' &&
    navigator.platform === 'MacIntel' &&
    navigator.maxTouchPoints > 1
  ) {
    return false
  }
  const viewerEnabled =
    pdfViewerEnabledOverride ??
    (typeof navigator !== 'undefined' && 'pdfViewerEnabled' in navigator
      ? (navigator as { pdfViewerEnabled?: boolean }).pdfViewerEnabled
      : undefined)
  if (viewerEnabled === false) return false
  return true
}

/** Returns the `[center - 2, center + 10]` sliding page window clamped to `[1, totalPages]`. */
export function getSlidingPageWindow(center: number, totalPages: number): number[] {
  const safeTotal = Math.max(1, Math.floor(totalPages || 1))
  const c = Math.max(1, Math.min(Math.floor(center || 1), safeTotal))
  const lo = Math.max(1, c - PDF_BACK_PAGES)
  const hi = Math.min(safeTotal, c + PDF_AHEAD_PAGES)
  const out: number[] = []
  for (let p = lo; p <= hi; p += 1) out.push(p)
  return out
}

export function PdfStreamViewer({
  docId,
  hash,
  initialPageCount,
  activePage,
  jumpSeq,
  onVisiblePageChange,
  onMetaPageCount,
}: {
  docId: string
  hash?: string
  initialPageCount?: number | null
  activePage: number
  jumpSeq: number
  onVisiblePageChange: (page: number) => void
  onMetaPageCount?: (count: number) => void
}) {
  const [totalPages, setTotalPages] = useState<number>(() => Math.max(1, initialPageCount || 1))
  const [aspectRatio, setAspectRatio] = useState(0.72)
  const [metaLoaded, setMetaLoaded] = useState(false)
  const [metaError, setMetaError] = useState('')
  const [centerPage, setCenterPage] = useState<number>(() => Math.max(1, activePage || 1))
  const [debouncedCenter, setDebouncedCenter] = useState<number>(() => Math.max(1, activePage || 1))
  const [zoomIndex, setZoomIndex] = useState(1)
  const [containerWidth, setContainerWidth] = useState(760)
  const [urls, setUrls] = useState<Map<number, string>>(() => new Map())
  const [failed, setFailed] = useState<Set<number>>(() => new Set())
  const [retryTick, setRetryTick] = useState(0)

  const scrollRef = useRef<HTMLDivElement>(null)
  const urlsRef = useRef<Map<number, string>>(new Map())
  const centerPageRef = useRef(centerPage)
  const suppressUntilRef = useRef(0)
  const lastJumpRef = useRef<{ seq: number; docId: string; metaReady: boolean }>({
    seq: -1,
    docId: '',
    metaReady: false,
  })

  centerPageRef.current = centerPage

  const zoom = ZOOM_STEPS[zoomIndex] ?? 1
  const baseWidth = Math.max(260, Math.min(containerWidth - 28, 880))
  const pageWidth = Math.round(baseWidth * zoom)
  const pageHeight = Math.max(180, Math.round(pageWidth / aspectRatio))
  const stride = pageHeight + PAGE_GAP
  const totalHeight = TOP_PAD * 2 + totalPages * pageHeight + Math.max(0, totalPages - 1) * PAGE_GAP
  const offsetTop = (p: number) => TOP_PAD + (p - 1) * stride
  const qs = hash ? `?h=${hash.slice(0, 12)}` : ''

  useEffect(() => {
    if (initialPageCount && initialPageCount > 0) {
      setTotalPages((prev) => (metaLoaded ? prev : initialPageCount))
    }
  }, [initialPageCount, metaLoaded])

  // Revoke all created blob URLs on unmount or document switch
  useEffect(() => {
    return () => {
      for (const u of urlsRef.current.values()) URL.revokeObjectURL(u)
      urlsRef.current.clear()
    }
  }, [docId, hash])

  // Measure available container width for responsive fit-width scaling
  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const measure = () => {
      if (el.clientWidth > 0) setContainerWidth(el.clientWidth)
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  // Fetch total page count & page aspect ratio
  useEffect(() => {
    let disposed = false
    const controller = new AbortController()
    setMetaLoaded(false)
    setMetaError('')
    void fetch(`/api/documents/${docId}/pdf-meta${qs}`, { signal: controller.signal })
      .then(async (r) => {
        if (!r.ok) {
          const ct = r.headers.get('content-type') || ''
          if (r.status === 404 && !ct.includes('application/json')) {
            throw new Error('流式渲染接口尚未生效：请在宿主机重启一次 literature-mcp 服务后刷新页面。')
          }
          const data = await r.json().catch(() => null)
          throw new Error(data?.error?.message ?? `无法读取 PDF 元信息（${r.status}）`)
        }
        return r.json()
      })
      .then((meta) => {
        if (disposed) return
        if (Number.isInteger(meta?.pageCount) && meta.pageCount > 0) {
          setTotalPages(meta.pageCount)
          onMetaPageCount?.(meta.pageCount)
        }
        if (typeof meta?.aspectRatio === 'number' && meta.aspectRatio > 0) {
          setAspectRatio(meta.aspectRatio)
        }
        setMetaLoaded(true)
      })
      .catch((e) => {
        if (!disposed && e?.name !== 'AbortError') {
          setMetaError((e as Error).message)
        }
      })
    return () => {
      disposed = true
      controller.abort()
    }
  }, [docId, qs])

  const scrollToPageExact = (targetPage: number) => {
    const el = scrollRef.current
    if (!el) return
    const clamped = Math.max(1, Math.min(targetPage, totalPages))
    suppressUntilRef.current = Date.now() + 140
    el.scrollTop = clamped === 1 ? 0 : Math.max(0, offsetTop(clamped) - 8)
  }

  // Handle explicit page jumps (initial search page, page input box, outline click, tab switch)
  useEffect(() => {
    const prev = lastJumpRef.current
    const isNewJump = prev.seq !== jumpSeq || prev.docId !== docId || (!prev.metaReady && metaLoaded)
    if (!isNewJump) return
    lastJumpRef.current = { seq: jumpSeq, docId, metaReady: metaLoaded }
    const target = Math.max(1, Math.min(activePage || 1, totalPages))
    setCenterPage(target)
    setDebouncedCenter(target)
    centerPageRef.current = target
    scrollToPageExact(target)
  }, [jumpSeq, docId, activePage, totalPages, metaLoaded])

  // Keep the currently centered page pinned across zoom, sidebar resize, and aspect-ratio updates
  useEffect(() => {
    if (centerPageRef.current > 1 || (scrollRef.current?.scrollTop ?? 0) > 0) {
      scrollToPageExact(centerPageRef.current)
    }
  }, [pageWidth, pageHeight, totalPages])

  // 150ms scroll debounce before triggering page fetches
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedCenter(centerPage)
    }, 150)
    return () => clearTimeout(timer)
  }, [centerPage])

  // Two-tier sliding-window priority fetch + far-page memory eviction
  useEffect(() => {
    const windowPages = getSlidingPageWindow(debouncedCenter, totalPages)
    const evictMin = debouncedCenter - 6
    const evictMax = debouncedCenter + 16
    let evicted = false
    for (const [p, objUrl] of urlsRef.current.entries()) {
      if (p < evictMin || p > evictMax) {
        URL.revokeObjectURL(objUrl)
        urlsRef.current.delete(p)
        evicted = true
      }
    }
    if (evicted) setUrls(new Map(urlsRef.current))

    const windowSet = new Set(windowPages)
    const tier1 = [debouncedCenter, debouncedCenter + 1].filter(
      (p) => windowSet.has(p) && !urlsRef.current.has(p),
    )
    const tier2Order = [
      debouncedCenter - 1,
      debouncedCenter + 2,
      debouncedCenter - 2,
      ...Array.from({ length: PDF_AHEAD_PAGES - 2 }, (_, idx) => debouncedCenter + 3 + idx),
    ]
    const tier2 = tier2Order.filter((p) => windowSet.has(p) && !urlsRef.current.has(p))

    if (!tier1.length && !tier2.length) return

    const controller = new AbortController()
    const loadPage = async (p: number) => {
      if (controller.signal.aborted || urlsRef.current.has(p)) return
      try {
        const res = await fetch(`/api/documents/${docId}/pages/${p}${qs}`, {
          signal: controller.signal,
        })
        if (!res.ok) {
          const ct = res.headers.get('content-type') || ''
          if (res.status === 404 && !ct.includes('application/json')) {
            setMetaError('流式渲染接口尚未生效：请在宿主机重启一次 literature-mcp 服务后刷新页面。')
          }
          throw new Error(`HTTP ${res.status}`)
        }
        const blob = await res.blob()
        if (controller.signal.aborted) return
        const prevUrl = urlsRef.current.get(p)
        if (prevUrl) URL.revokeObjectURL(prevUrl)
        const objUrl = URL.createObjectURL(blob)
        urlsRef.current.set(p, objUrl)
        setUrls(new Map(urlsRef.current))
        setFailed((prev) => {
          if (!prev.has(p)) return prev
          const next = new Set(prev)
          next.delete(p)
          return next
        })
      } catch (e: any) {
        if (e?.name === 'AbortError' || controller.signal.aborted) return
        setFailed((prev) => {
          if (prev.has(p)) return prev
          const next = new Set(prev)
          next.add(p)
          return next
        })
      }
    }

    void (async () => {
      if (tier1.length > 0) {
        await Promise.all(tier1.map(loadPage))
      }
      for (const p of tier2) {
        if (controller.signal.aborted) break
        await loadPage(p)
      }
    })()

    return () => {
      controller.abort()
    }
  }, [docId, qs, debouncedCenter, totalPages, retryTick])

  function handleScroll() {
    if (Date.now() < suppressUntilRef.current) return
    const el = scrollRef.current
    if (!el) return
    const probeY = el.scrollTop + Math.min(el.clientHeight * 0.35, 220)
    const nextPage = Math.max(1, Math.min(totalPages, Math.floor((probeY - TOP_PAD) / stride) + 1))
    if (nextPage !== centerPageRef.current) {
      centerPageRef.current = nextPage
      setCenterPage(nextPage)
      onVisiblePageChange(nextPage)
    }
  }

  const mountedPages = getSlidingPageWindow(centerPage, totalPages)

  return (
    <div className="pdf-stream-wrap">
      <div className="pdf-stream-bar">
        <span className="pdf-stream-status">
          第 <strong>{centerPage}</strong> / {totalPages} 页{' '}
          <small>· 按页流式（前 {PDF_BACK_PAGES} 后 {PDF_AHEAD_PAGES}）</small>
        </span>
        <div className="pdf-stream-actions">
          <button
            type="button"
            disabled={zoomIndex <= 0}
            aria-label="缩小页面"
            title="缩小页面"
            onClick={() => setZoomIndex((idx) => Math.max(0, idx - 1))}
          >
            −
          </button>
          <button
            type="button"
            title="重置为适应宽度"
            onClick={() => setZoomIndex(1)}
          >
            {Math.round(zoom * 100)}%
          </button>
          <button
            type="button"
            disabled={zoomIndex >= ZOOM_STEPS.length - 1}
            aria-label="放大页面"
            title="放大页面"
            onClick={() => setZoomIndex((idx) => Math.min(ZOOM_STEPS.length - 1, idx + 1))}
          >
            ＋
          </button>
          <a
            className="button pdf-stream-raw"
            href={`/api/documents/${docId}/file${qs}`}
            target="_blank"
            rel="noopener noreferrer"
            title="在系统或浏览器原生阅读器打开完整 PDF"
          >
            原 PDF ↗
          </a>
        </div>
      </div>
      {metaError && (
        <p role="alert" className="warning pdf-stream-alert">
          {metaError}
        </p>
      )}
      <div className="pdf-stream-scroll" ref={scrollRef} onScroll={handleScroll}>
        <div className="pdf-stream-canvas" style={{ height: totalHeight, minWidth: pageWidth + 24 }}>
          {mountedPages.map((p) => {
            const imgUrl = urls.get(p)
            const isFailed = failed.has(p)
            return (
              <div
                key={p}
                className="pdf-stream-page"
                data-stream-page={p}
                style={{ top: offsetTop(p), width: pageWidth, height: pageHeight }}
              >
                {imgUrl ? (
                  <img className="pdf-page-img" src={imgUrl} alt={`PDF 第 ${p} 页`} decoding="async" />
                ) : isFailed ? (
                  <div className="pdf-page-skeleton">
                    <span>第 {p} 页加载失败</span>
                    <button
                      type="button"
                      onClick={() => {
                        setFailed((prev) => {
                          const next = new Set(prev)
                          next.delete(p)
                          return next
                        })
                        setRetryTick((t) => t + 1)
                      }}
                    >
                      重试
                    </button>
                  </div>
                ) : (
                  <div className="pdf-page-skeleton">
                    <span>第 {p} 页 · 加载中…</span>
                  </div>
                )}
                <span className="pdf-page-badge">{p}</span>
              </div>
            )
          })}
        </div>
      </div>
    </div>
  )
}
