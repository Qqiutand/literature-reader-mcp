import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { api, type Snapshot } from './api.ts'
import { Modal } from './components.tsx'
import { readerHref } from './Library.tsx'

interface SearchHit {
  documentRef: string
  parentTitle: string
  title: string
  docFormat?: string
  startOrdinal?: number
  page?: number | null
  headingPath?: string[]
  text: string
  attachmentRef?: string
  attachmentName?: string
  sourceKind?: string
}

function highlightTerms(text: string, rawQuery: string): ReactNode {
  const terms = rawQuery
    .trim()
    .split(/\s+/)
    .filter((t) => t.length >= 1)
    .slice(0, 8)
  if (!terms.length) return text
  const escaped = terms.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  const re = new RegExp(`(${escaped.join('|')})`, 'gi')
  const parts = text.split(re)
  if (parts.length <= 1) return text
  const lowerTerms = new Set(terms.map((t) => t.toLowerCase()))
  return parts.map((part, idx) =>
    lowerTerms.has(part.toLowerCase()) ? <mark key={idx}>{part}</mark> : part,
  )
}

export function SearchModal({
  state,
  defaultSetId,
  onClose,
  onJump,
}: {
  state: Snapshot
  defaultSetId?: string
  onClose: () => void
  onJump: (target: { docId: string; page?: number; tab?: string; ordinal?: number }) => void
}) {
  const [query, setQuery] = useState('')
  const [setId, setSetId] = useState(defaultSetId ?? '')
  const [hits, setHits] = useState<SearchHit[]>([])
  const [nextOffset, setNextOffset] = useState<number | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    inputRef.current?.focus()
  }, [])

  const trimmed = query.trim()

  useEffect(() => {
    if (!trimmed) {
      setHits([])
      setNextOffset(null)
      setError('')
      setLoading(false)
      return
    }
    const controller = new AbortController()
    const timer = setTimeout(() => {
      setLoading(true)
      setError('')
      const params = new URLSearchParams({ q: trimmed, limit: '24' })
      if (setId) params.set('setId', setId)
      api('/search?' + params.toString(), undefined, 'GET', controller.signal)
        .then((res) => {
          setHits(res.results ?? [])
          setNextOffset(res.nextOffset ?? null)
        })
        .catch((e) => {
          if (e?.name !== 'AbortError') setError((e as Error).message)
        })
        .finally(() => {
          if (!controller.signal.aborted) setLoading(false)
        })
    }, 180)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [trimmed, setId])

  async function loadMore() {
    if (nextOffset === null || !trimmed || loading) return
    setLoading(true)
    try {
      const params = new URLSearchParams({ q: trimmed, limit: '24', offset: String(nextOffset) })
      if (setId) params.set('setId', setId)
      const res = await api('/search?' + params.toString())
      setHits((prev) => [...prev, ...(res.results ?? [])])
      setNextOffset(res.nextOffset ?? null)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setLoading(false)
    }
  }

  const sortedSets = useMemo(
    () => [...state.sets].sort((a, b) => a.name.localeCompare(b.name, 'zh-CN', { numeric: true })),
    [state.sets],
  )

  return (
    <Modal title="全库正文检索" wide onClose={onClose} className="search-palette-modal">
      <div className="search-palette-bar">
        <input
          ref={inputRef}
          aria-label="全库正文搜索关键词"
          placeholder="输入定理、概念、公式符号或正文关键词（支持中英文分词）…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <select
          aria-label="检索范围"
          value={setId}
          onChange={(e) => setSetId(e.target.value)}
        >
          <option value="">全库文献 ({state.documents.length} 部)</option>
          {sortedSets.map((s) => (
            <option key={s.id} value={s.id}>
              书单：{s.name} ({s.documentIds.length})
            </option>
          ))}
        </select>
      </div>
      <div className="modal-body search-palette-results">
        {!trimmed ? (
          <div className="search-palette-empty">
            <p>跨全库正文段落、章节标题、解析附件与 Markdown 笔记进行全文检索。</p>
            <small>
              点击结果在新标签页打开原书对应页码（不关闭当前检索窗，可连续打开多本对比）；点右侧「本页预览」可在当前页分栏查看。
            </small>
          </div>
        ) : error ? (
          <p className="error">{error}</p>
        ) : hits.length === 0 && !loading ? (
          <div className="search-palette-empty">
            <p>没有在已解析正文中找到「{trimmed}」</p>
            <small>请确认目标 PDF／EPUB 已完成解析，或尝试拆分为更短的核心词。</small>
          </div>
        ) : (
          <div className="search-hit-list">
            {hits.map((h, i) => {
              const defaultTab = h.sourceKind ? 'attachments' : 'original'
              const targetPage = h.page && h.page > 0 ? h.page : 1
              const newTabHref = readerHref(h.documentRef, defaultTab, targetPage, h.startOrdinal)
              const snippet = h.text.length > 320 ? h.text.slice(0, 320) + '…' : h.text
              return (
                <article
                  className="search-hit-item"
                  key={`${h.documentRef}:${h.attachmentRef ?? ''}:${h.startOrdinal ?? i}:${i}`}
                >
                  <a
                    className="search-hit-open"
                    href={newTabHref}
                    target="_blank"
                    rel="noopener noreferrer"
                    title="在新标签页打开完整阅读器并定位到该页"
                  >
                    <div className="search-hit-head">
                      <strong className="search-hit-book">{h.parentTitle}</strong>
                      {h.headingPath && h.headingPath.length > 0 && (
                        <span className="search-hit-chapter">
                          {h.headingPath.join(' › ')}
                        </span>
                      )}
                      <span className="search-hit-loc">
                        {h.sourceKind === 'attachment-note'
                          ? `笔记 · ${h.title}`
                          : h.sourceKind === 'attachment'
                            ? `附件 · ${h.attachmentName}${h.page ? ` · P.${h.page}` : ''}`
                            : h.page
                              ? `P. ${h.page}`
                              : h.startOrdinal !== undefined
                                ? `¶${h.startOrdinal}`
                                : ''}
                      </span>
                      <span className="search-hit-tab-badge">↗ 新标签</span>
                    </div>
                    <p className="search-hit-snippet">{highlightTerms(snippet, trimmed)}</p>
                  </a>
                  <button
                    type="button"
                    className="search-hit-preview-btn"
                    title="在当前页右侧分栏打开预览"
                    aria-label={`在当前页预览 ${h.parentTitle} 第 ${targetPage} 页`}
                    onClick={() => {
                      onJump({
                        docId: h.documentRef,
                        page: targetPage,
                        tab: defaultTab,
                        ordinal: h.startOrdinal,
                      })
                      onClose()
                    }}
                  >
                    本页预览
                  </button>
                </article>
              )
            })}
            {nextOffset !== null && (
              <button type="button" className="load-more" disabled={loading} onClick={loadMore}>
                {loading ? '正在检索…' : '加载更多命中段落'}
              </button>
            )}
          </div>
        )}
      </div>
      <footer>
        <div className="modal-footer-summary">
          <strong>{loading ? '正在检索…' : trimmed ? `已展示 ${hits.length} 条命中` : 'SQLite FTS5 全文引擎'}</strong>
          <small>点击结果在新标签页打开原书对应页码（不关闭检索窗）；切到「结构内容」自动定位并高亮命中段落</small>
        </div>
        <button onClick={onClose}>关闭</button>
      </footer>
    </Modal>
  )
}
