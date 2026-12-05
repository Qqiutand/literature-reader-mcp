import { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import ePub from 'epubjs'
import {
  api,
  date,
  documentFolderIds,
  folderPath,
  inDocumentFolder,
  stateLabels,
  upload,
  type Snapshot,
} from './api.ts'
import { BookCover } from './BookCover.tsx'
import { CopyBlockButton, StructuredBlockBody, handleStructuredCopy } from './StructuredBlock.tsx'
import { PdfStreamViewer, canEmbedNativePdf } from './PdfStreamViewer.tsx'
import { FolderOptions, Modal } from './components.tsx'
import AutoContinue from './AutoContinue.tsx'
import { loadOpenDocument, loadReadingPosition, saveOpenDocument, saveReadingPosition } from './readingPosition.ts'
import { FolderSelect, FolderIndex } from './FolderSelect.tsx'
import DeleteAction from './DeleteAction.tsx'
import { DocumentFolderBadges, DocumentFoldersDialog, FolderMultiSelect } from './DocumentFolders.tsx'
import { SetMultiSelect } from './SetFolders.tsx'
import { ZoteroSyncPanel } from './ZoteroSync.tsx'
const Attachments = lazy(() => import('./Attachments.tsx'))

const useIsomorphicLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect

export function readerHref(docId: string, tab?: string, page?: number, ordinal?: number) {
  const params = new URLSearchParams({ doc: docId })
  if (tab && tab !== 'original') params.set('tab', tab)
  if (page && page > 1) params.set('page', String(page))
  if (ordinal !== undefined && Number.isFinite(ordinal) && ordinal >= 0) {
    params.set('ordinal', String(Math.floor(ordinal)))
  }
  return '/?' + params.toString()
}

function fileIdentity(f: File) {
  return `${f.webkitRelativePath || f.name}::${f.size}::${f.lastModified}`
}
function formatBytes(bytes: number) {
  if (bytes >= 1024 * 1024) return (bytes / 1024 / 1024).toFixed(1) + ' MB'
  return Math.max(1, Math.round(bytes / 1024)) + ' KB'
}

const importSkipTargetsKey = 'literature-reader:import-skip-targets:v1'

function readImportSkipTargets(): boolean {
  try {
    return localStorage.getItem(importSkipTargetsKey) === '1'
  } catch {
    return false
  }
}

export function ImportDialog({
  state,
  onClose,
  onRefresh,
  notify,
}: {
  state: Snapshot
  onClose: () => void
  onRefresh: () => void
  notify: (s: string) => void
}) {
  const [sourceTab, setSourceTab] = useState<'local' | 'zotero'>('local'),
    [targetTab, setTargetTab] = useState<'folders' | 'sets'>('folders'),
    [skipTargets, setSkipTargets] = useState<boolean>(readImportSkipTargets),
    [files, setFiles] = useState<File[]>([]),
    [dragging, setDragging] = useState(false),
    [recursive, setRecursive] = useState(true),
    [folders, setFolders] = useState<string[]>([]),
    [sets, setSets] = useState<string[]>([]),
    [busy, setBusy] = useState(false),
    [progress, setProgress] = useState(''),
    [results, setResults] = useState<{ name: string; ok: boolean; message: string }[]>([])

  function updateSkipTargets(next: boolean) {
    setSkipTargets(next)
    if (next) {
      setFolders([])
      setSets([])
    }
    try {
      localStorage.setItem(importSkipTargetsKey, next ? '1' : '0')
    } catch {
      // Ignore storage errors
    }
  }

  function appendFiles(incoming: File[]) {
    if (!incoming.length) return
    setFiles((prev) => {
      const map = new Map(prev.map((f) => [fileIdentity(f), f]))
      for (const f of incoming) map.set(fileIdentity(f), f)
      return [...map.values()]
    })
  }

  const supported = files.filter((f) => /\.(pdf|epub)$/i.test(f.name))
  const ignoredCount = files.length - supported.length
  const filtered = supported.filter(
    (f) => recursive || !f.webkitRelativePath || f.webkitRelativePath.split('/').length <= 2,
  )

  async function submit() {
    setBusy(true)
    setResults([])
    let succeeded = 0
    const report: any[] = []
    for (let i = 0; i < filtered.length; i++) {
      const file = filtered[i]
      setProgress(`${i + 1} / ${filtered.length} · ${file.name}`)
      try {
        const r = await upload(file, skipTargets ? [] : folders, skipTargets ? [] : sets)
        succeeded++
        report.push({
          name: file.name,
          ok: true,
          message: r.duplicate ? '已存在，保留原分类并关联所选分类和书单' : '已保存并加入解析队列',
        })
      } catch (e) {
        report.push({ name: file.name, ok: false, message: (e as Error).message })
      }
      setResults([...report])
      onRefresh()
    }
    setBusy(false)
    setProgress('上传完成')
    if (succeeded === filtered.length) setFiles([])
    notify(`已接收 ${succeeded} / ${filtered.length} 份文件；解析在后台继续`)
  }
  return (
    <Modal
      title="导入文献"
      wide
      onClose={() => {
        if (!busy) onClose()
      }}
    >
      <div className="modal-body import-dialog-body">
        <div className="row spread import-mode-bar">
          <div className="segmented" role="tablist" aria-label="导入来源">
            <button
              type="button"
              role="tab"
              aria-selected={sourceTab === 'local'}
              className={sourceTab === 'local' ? 'active' : ''}
              disabled={busy}
              onClick={() => setSourceTab('local')}
            >
              本地文件／文件夹
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={sourceTab === 'zotero'}
              className={sourceTab === 'zotero' ? 'active' : ''}
              disabled={busy}
              onClick={() => setSourceTab('zotero')}
            >
              从 Zotero 同步增量
            </button>
          </div>
          <span className="muted import-hint-inline">
            PDF 串行进 MinerU · EPUB 本机秒级解析（上限 512 MiB/份）
          </span>
        </div>

        {sourceTab === 'zotero' ? (
          <ZoteroSyncPanel onRefresh={onRefresh} />
        ) : (
          <>
            <div
              className={'import-drop' + (dragging ? ' dragover' : '') + (filtered.length ? ' has-files' : '')}
              onDragOver={(e) => {
                e.preventDefault()
                if (!busy) setDragging(true)
              }}
              onDragLeave={(e) => {
                if (e.currentTarget === e.target) setDragging(false)
              }}
              onDrop={(e) => {
                e.preventDefault()
                setDragging(false)
                if (busy) return
                appendFiles(Array.from(e.dataTransfer.files ?? []))
              }}
            >
              <div className="import-drop-actions">
                <span className="import-drop-prompt">拖拽 PDF／EPUB 到此处，或</span>
                <label className="button primary">
                  选择文件（可多选追加）
                  <input
                    type="file"
                    accept=".pdf,.epub"
                    multiple
                    hidden
                    disabled={busy}
                    onChange={(e) => {
                      appendFiles(Array.from(e.target.files ?? []))
                      e.currentTarget.value = ''
                    }}
                  />
                </label>
                <label className="button">
                  选择文件夹
                  <input
                    type="file"
                    {...({ webkitdirectory: '', directory: '' } as any)}
                    multiple
                    hidden
                    disabled={busy}
                    onChange={(e) => {
                      appendFiles(Array.from(e.target.files ?? []))
                      e.currentTarget.value = ''
                    }}
                  />
                </label>
                <label className="check import-recursive-check">
                  <input
                    type="checkbox"
                    checked={recursive}
                    disabled={busy}
                    onChange={(e) => setRecursive(e.target.checked)}
                  />
                  包含子文件夹
                </label>
              </div>
              {files.length > 0 && (
                <div className="import-selected-files">
                  <div className="row spread import-selected-header">
                    <span>
                      待导入 <strong>{filtered.length}</strong> 份 PDF／EPUB
                      {ignoredCount > 0 ? `（已自动忽略 ${ignoredCount} 个其他格式文件）` : ''}
                    </span>
                    <button type="button" className="chip-clear" disabled={busy} onClick={() => setFiles([])}>
                      清空文件
                    </button>
                  </div>
                  <div className="import-file-list">
                    {filtered.slice(0, 60).map((f) => {
                      const key = fileIdentity(f)
                      const isEpub = /\.epub$/i.test(f.name)
                      return (
                        <div className="import-file-chip" key={key}>
                          <span className={'badge ' + (isEpub ? 'epub' : 'pdf')}>
                            {isEpub ? 'EPUB' : 'PDF'}
                          </span>
                          <span className="import-file-name" title={f.webkitRelativePath || f.name}>
                            {f.webkitRelativePath || f.name}
                          </span>
                          <small>{formatBytes(f.size)}</small>
                          <button
                            type="button"
                            aria-label={`移除 ${f.name}`}
                            disabled={busy}
                            onClick={() => setFiles((prev) => prev.filter((item) => fileIdentity(item) !== key))}
                          >
                            ×
                          </button>
                        </div>
                      )
                    })}
                    {filtered.length > 60 && (
                      <small className="muted">…还有 {filtered.length - 60} 份文件已就绪</small>
                    )}
                  </div>
                </div>
              )}
            </div>

            <div className="import-targets-section">
              {skipTargets ? (
                <div className="import-skip-banner">
                  <span>已开启直接导入：导入时不询问加入分类或书单，选好文件即可直接入库。</span>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => updateSkipTargets(false)}
                  >
                    展开分类／书单选择
                  </button>
                </div>
              ) : (
                <>
                  <div className="import-targets-header">
                    <div className="segmented" role="tablist" aria-label="导入归属设置">
                      <button
                        type="button"
                        role="tab"
                        aria-selected={targetTab === 'folders'}
                        className={targetTab === 'folders' ? 'active' : ''}
                        disabled={busy}
                        onClick={() => setTargetTab('folders')}
                      >
                        加入分类{folders.length > 0 ? ` (${folders.length})` : ''}
                      </button>
                      <button
                        type="button"
                        role="tab"
                        aria-selected={targetTab === 'sets'}
                        className={targetTab === 'sets' ? 'active' : ''}
                        disabled={busy}
                        onClick={() => setTargetTab('sets')}
                      >
                        同时加入书单{sets.length > 0 ? ` (${sets.length})` : ''}
                      </button>
                    </div>
                    <button
                      type="button"
                      className="import-skip-toggle"
                      disabled={busy}
                      title="隐藏分类与书单面板，以后导入默认不询问、直接入库"
                      onClick={() => updateSkipTargets(true)}
                    >
                      导入时不询问加入书单／分类
                    </button>
                  </div>

                  {(folders.length > 0 || sets.length > 0) && (
                    <div className="import-selected-strip">
                      {folders.map((id) => (
                        <button
                          type="button"
                          key={'f-' + id}
                          className="category-chip"
                          aria-label={'取消分类 ' + folderPath(state.folders, id)}
                          onClick={() => setFolders(folders.filter((x) => x !== id))}
                        >
                          分类：{folderPath(state.folders, id)} ×
                        </button>
                      ))}
                      {sets.map((id) => {
                        const s = state.sets.find((item) => item.id === id)
                        if (!s) return null
                        return (
                          <button
                            type="button"
                            key={'s-' + id}
                            className="category-chip set-chip"
                            aria-label={'取消书单 ' + s.name}
                            onClick={() => setSets(sets.filter((x) => x !== id))}
                          >
                            书单：{s.name} ×
                          </button>
                        )
                      })}
                      {folders.length + sets.length > 1 && (
                        <button
                          type="button"
                          className="chip-clear"
                          onClick={() => {
                            setFolders([])
                            setSets([])
                          }}
                        >
                          清空已选
                        </button>
                      )}
                    </div>
                  )}

                  <fieldset disabled={busy} className="import-target-card">
                    {targetTab === 'folders' ? (
                      <FolderMultiSelect
                        folders={state.folders}
                        value={folders}
                        onChange={setFolders}
                        onRefresh={onRefresh}
                        notify={notify}
                        hideSelectedChips
                      />
                    ) : (
                      <SetMultiSelect
                        setFolders={state.setFolders}
                        sets={state.sets}
                        value={sets}
                        onChange={setSets}
                        onRefresh={onRefresh}
                        notify={notify}
                        hideSelectedChips
                      />
                    )}
                  </fieldset>
                </>
              )}
            </div>

            {progress && <p role="status" className="import-progress">{progress}</p>}
            {results.length > 0 && (
              <div className="import-results">
                {results.map((r, i) => (
                  <p key={i} className={r.ok ? '' : 'error'}>
                    {r.name}：{r.message}
                  </p>
                ))}
              </div>
            )}
          </>
        )}
      </div>
      <footer>
        {sourceTab === 'local' && (
          <div className="modal-footer-summary" aria-live="polite">
            <strong>待导入 {filtered.length} 份</strong>
            <small>
              {skipTargets
                ? '直接导入（不加分类与书单）'
                : `${folders.length ? `${folders.length} 个分类` : '未指定分类'} · ${sets.length ? `${sets.length} 份书单` : '未指定书单'}`}
            </small>
          </div>
        )}
        <button disabled={busy} onClick={onClose}>
          关闭
        </button>
        {sourceTab === 'local' && (
          <button className="primary" disabled={busy || !filtered.length} onClick={submit}>
            {busy ? '正在上传…' : `开始导入${filtered.length ? ` (${filtered.length})` : ''}`}
          </button>
        )}
      </footer>
    </Modal>
  )
}
function EpubPreview({
  id,
  hash,
  targetHref,
}: {
  id: string
  hash?: string
  targetHref?: { href: string; seq: number } | null
}) {
  const host = useRef<HTMLDivElement>(null),
    rendition = useRef<any>(),
    latestTarget = useRef(targetHref),
    [toc, setToc] = useState<{ label: string; href: string }[]>([]),
    [error, setError] = useState('')
  latestTarget.current = targetHref
  useEffect(() => {
    if (!targetHref?.href || !rendition.current) return
    void rendition.current.display(targetHref.href).catch((e: Error) => setError(e.message))
  }, [targetHref?.href, targetHref?.seq])
  useEffect(() => {
    let disposed = false
    let book: any
    setError('')
    setToc([])
    const controller = new AbortController()
    const qs = hash ? `?h=${hash.slice(0, 12)}` : ''
    void fetch(`/api/documents/${id}/file${qs}`, { signal: controller.signal })
      .then((r) => {
        if (!r.ok) throw new Error(`原文件读取失败（${r.status}）`)
        return r.arrayBuffer()
      })
      .then(async (bytes) => {
        if (disposed) return
        book = ePub(bytes)
        const r = book.renderTo(host.current!, {
          width: '100%',
          height: '100%',
          manager: 'continuous',
          flow: 'scrolled-doc',
          spread: 'none',
          allowScriptedContent: false,
          allowPopups: false,
        })
        rendition.current = r
        const initialHref = latestTarget.current?.href
        if (initialHref) {
          await r.display(initialHref).catch(() => r.display())
        } else {
          await r.display()
        }
        const navigation = await book.loaded.navigation
        const flatten = (items: any[], depth = 0): { label: string; href: string }[] =>
          items.flatMap((item) => [
            { label: '　'.repeat(depth) + item.label, href: item.href },
            ...flatten(item.subitems ?? [], depth + 1),
          ])
        if (!disposed) setToc(flatten(navigation.toc))
      })
      .catch((e) => {
        if (!disposed) setError('EPUB 预览失败：' + e.message)
      })
    return () => {
      disposed = true
      controller.abort()
      rendition.current = undefined
      book?.destroy()
      host.current?.replaceChildren()
    }
  }, [id])
  return (
    <div className="epub-wrap">
      <div className="row">
        <button onClick={() => rendition.current?.prev()}>上一屏</button>
        <span>EPUB · 连续滚动</span>
        {toc.length > 0 && (
          <select
            aria-label="EPUB 目录跳转"
            defaultValue=""
            onChange={(e) => {
              if (e.target.value)
                void rendition.current?.display(e.target.value).catch((e: Error) => setError(e.message))
            }}
          >
            <option value="">跳转章节</option>
            {toc.map((item, i) => (
              <option key={i} value={item.href}>
                {item.label}
              </option>
            ))}
          </select>
        )}
        <button onClick={() => rendition.current?.next()}>下一屏</button>
      </div>
      {error && <p role="alert">{error}</p>}
      <div ref={host} className="epub-host" />
    </div>
  )
}
const previewTabs = ['original', 'structured', 'info', 'attachments'] as const
const RENDER_MATH_KEY = 'literature-reader:render-math:v1'
const READER_TONE_KEY = 'literature-reader:reader-tone:v1'
const PDF_STREAM_KEY = 'literature-reader:pdf-stream:v1'
type ReaderTone = 'white' | 'sepia' | 'dark'

function readPdfStreamPref(): boolean {
  if (!canEmbedNativePdf()) return true
  try {
    return localStorage.getItem(PDF_STREAM_KEY) === '1'
  } catch {
    return false
  }
}

function readMathPref(): boolean {
  try {
    return localStorage.getItem(RENDER_MATH_KEY) !== '0'
  } catch {
    return true
  }
}
function readReaderTone(): ReaderTone {
  try {
    const v = localStorage.getItem(READER_TONE_KEY)
    return v === 'sepia' || v === 'dark' ? v : 'white'
  } catch {
    return 'white'
  }
}

function initialOriginFor(
  format: string | undefined,
  startPage: number,
  initialOrdinal?: number,
): { start: number } | { page: number } {
  if (format === 'pdf' && startPage > 1) return { page: startPage }
  if (initialOrdinal !== undefined) return { start: initialOrdinal }
  if (startPage > 1) return { page: startPage }
  return { start: 0 }
}

export function Preview({
  doc,
  state,
  refresh,
  notify,
  onClose,
  standalone = false,
  initialTab,
  initialPage,
  initialOrdinal,
  quietRestore = false,
  onOpenSearch,
}: {
  doc: any
  state: Snapshot
  refresh: () => void
  notify: (s: string) => void
  onClose?: () => void
  standalone?: boolean
  initialTab?: string
  initialPage?: number
  initialOrdinal?: number
  quietRestore?: boolean
  onOpenSearch?: () => void
}) {
  const startPage = Math.max(1, Math.floor(initialPage || 1))
  const startTab = previewTabs.includes(initialTab as (typeof previewTabs)[number]) ? initialTab! : 'original'
  const nativePdfSupported = canEmbedNativePdf()
  const [tab, setTab] = useState(startTab),
    [content, setContent] = useState<any>(),
    [error, setError] = useState(''),
    [outlineOpen, setOutlineOpen] = useState(false),
    [foldersOpen, setFoldersOpen] = useState(false),
    [renderMath, setRenderMath] = useState(readMathPref),
    [tone, setTone] = useState<ReaderTone>(readReaderTone),
    [streamPdf, setStreamPdf] = useState<boolean>(readPdfStreamPref),
    [pdfJumpSeq, setPdfJumpSeq] = useState(0),
    [detectedPageCount, setDetectedPageCount] = useState<number | null>(null),
    [highlightOrdinal, setHighlightOrdinal] = useState<number | undefined>(quietRestore ? undefined : initialOrdinal),
    [origin, setOrigin] = useState<{ start: number } | { page: number }>(() =>
      initialOriginFor(doc.format, startPage, initialOrdinal),
    ),
    [epubTarget, setEpubTarget] = useState<{ href: string; seq: number } | null>(null),
    [reindexing, setReindexing] = useState(false),
    [page, setPage] = useState(startPage),
    [pageInput, setPageInput] = useState(String(startPage)),
    [title, setTitle] = useState(doc.title),
    [authors, setAuthors] = useState(doc.authors ?? ''),
    [summary, setSummary] = useState(doc.summary?.text ?? ''),
    [history, setHistory] = useState<any[] | null>(null),
    structuredRef = useRef<HTMLDivElement>(null),
    prependAnchorRef = useRef<{ scrollHeight: number } | null>(null),
    anchor = useRef<{ ordinal: number; page: number } | null>(null),
    reveal = useRef<{ ordinal?: number; page?: number } | null>(
      initialOrdinal !== undefined ? { ordinal: initialOrdinal } : startPage > 1 ? { page: startPage } : null,
    ),
    checkedInitialOrdinal = useRef(false),
    pendingEpubOrdinal = useRef<number | undefined>(initialOrdinal),
    pendingEpubPage = useRef<boolean>(doc.format === 'epub' && startPage > 1 && initialOrdinal === undefined)
  const effectivePageCount = doc.page_count || detectedPageCount

  function toggleStreamPdf() {
    setStreamPdf((prev) => {
      const next = !prev
      try {
        localStorage.setItem(PDF_STREAM_KEY, next ? '1' : '0')
      } catch {}
      return next
    })
    setPdfJumpSeq((s) => s + 1)
  }
  function toggleRenderMath() {
    setRenderMath((prev) => {
      const next = !prev
      try {
        localStorage.setItem(RENDER_MATH_KEY, next ? '1' : '0')
      } catch {}
      return next
    })
  }
  function updateTone(next: ReaderTone) {
    setTone(next)
    try {
      localStorage.setItem(READER_TONE_KEY, next)
    } catch {}
  }

  useEffect(() => {
    const p = Math.max(1, Math.floor(initialPage || 1))
    const nextTab = previewTabs.includes(initialTab as (typeof previewTabs)[number]) ? initialTab! : 'original'
    setTab(nextTab)
    setTitle(doc.title)
    setAuthors(doc.authors ?? '')
    setSummary(doc.summary?.text ?? '')
    setContent(undefined)
    setDetectedPageCount(null)
    setHighlightOrdinal(quietRestore ? undefined : initialOrdinal)
    checkedInitialOrdinal.current = false
    pendingEpubOrdinal.current = initialOrdinal
    pendingEpubPage.current = doc.format === 'epub' && p > 1 && initialOrdinal === undefined
    setOrigin(initialOriginFor(doc.format, p, initialOrdinal))
    setEpubTarget(null)
    setPage(p)
    setPageInput(String(p))
    setPdfJumpSeq((s) => s + 1)
    setHistory(null)
    anchor.current = null
    prependAnchorRef.current = null
    reveal.current = initialOrdinal !== undefined ? { ordinal: initialOrdinal } : p > 1 ? { page: p } : null
  }, [doc.id, initialPage, initialTab, initialOrdinal])
  useEffect(() => {
    if (doc.state !== 'ready') return
    let disposed = false
    setError('')
    const vParam = doc.content_hash ? `&v=${doc.content_hash.slice(0, 12)}` : ''
    api(
      `/documents/${doc.id}/content?${'page' in origin ? `page=${origin.page}` : `start=${origin.start}`}${vParam}`,
    )
      .then((r) => {
        if (disposed) return
        if (
          initialOrdinal !== undefined &&
          !checkedInitialOrdinal.current &&
          'page' in origin &&
          !r.blocks?.some((b: any) => b.ordinal === initialOrdinal)
        ) {
          checkedInitialOrdinal.current = true
          setOrigin({ start: initialOrdinal })
          return
        }
        checkedInitialOrdinal.current = true
        if (doc.format === 'epub' && (pendingEpubOrdinal.current !== undefined || pendingEpubPage.current)) {
          const targetOrd = pendingEpubOrdinal.current
          pendingEpubOrdinal.current = undefined
          pendingEpubPage.current = false
          const matchBlock =
            (targetOrd !== undefined ? r.blocks?.find((b: any) => b.ordinal === targetOrd) : undefined) ??
            r.blocks?.[0]
          const loc = matchBlock?.sourceLocator
          if (loc?.href) {
            const href = loc.fragment ? `${loc.href}#${loc.fragment}` : loc.href
            setEpubTarget((prev) => ({ href, seq: (prev?.seq ?? 0) + 1 }))
          }
        }
        setContent(r)
      })
      .catch((e) => {
        if (!disposed) setError(e.message)
      })
    return () => {
      disposed = true
    }
  }, [doc.id, doc.state, doc.content_hash, origin])
  async function save(kind: 'metadata' | 'summary') {
    try {
      if (kind === 'metadata')
        await api(
          '/documents/' + doc.id,
          { title, authors, expectedVersion: doc.version },
          'PATCH',
        )
      else await api(`/documents/${doc.id}/summary`, { text: summary, expectedVersion: doc.version })
      refresh()
      notify('已保存')
    } catch (e) {
      notify((e as Error).message)
    }
  }
  /** 结构内容里滚动时记住最上方的块，切标签后按它对齐。 */
  useEffect(() => {
    const root = structuredRef.current
    if (tab !== 'structured' || !root || !content) return
    const visible = new Set<HTMLElement>(),
      observer = new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            const element = entry.target as HTMLElement
            if (entry.isIntersecting) visible.add(element)
            else visible.delete(element)
          }
          let top: HTMLElement | null = null
          for (const element of visible) if (!top || element.offsetTop < top.offsetTop) top = element
          if (top)
            anchor.current = { ordinal: Number(top.dataset.ordinal), page: Number(top.dataset.page) || page }
        },
        { root, threshold: 0 },
      )
    for (const section of root.querySelectorAll<HTMLElement>('section.block')) observer.observe(section)
    return () => observer.disconnect()
  }, [content, tab, doc.id])
  /** 向上补齐前序块后，同步补偿 scrollHeight 增量以保持当前阅读位置不跳动。 */
  useIsomorphicLayoutEffect(() => {
    const pending = prependAnchorRef.current
    const root = structuredRef.current
    if (!pending || !root) return
    prependAnchorRef.current = null
    const delta = root.scrollHeight - pending.scrollHeight
    if (delta > 0) root.scrollTop += delta
  }, [content])
  /** 内容就位后滚到目标块：页码跳转落在该页第一个块，切回结构内容落在离开时的块。 */
  useEffect(() => {
    const root = structuredRef.current,
      target = reveal.current
    if (tab !== 'structured' || !root || !target) return
    const node = [...root.querySelectorAll<HTMLElement>('section.block')].find((section) =>
      target.ordinal !== undefined
        ? Number(section.dataset.ordinal) === target.ordinal
        : Number(section.dataset.page) >= (target.page ?? 1),
    )
    if (node) {
      const rootRect = root.getBoundingClientRect()
      const nodeRect = node.getBoundingClientRect()
      root.scrollTop += nodeRect.top - rootRect.top - 12
      reveal.current = null
    }
  }, [content, tab])
  /** 记住阅读位置：服务重启或刷新页面后，可回到离开时的标签、页码与段落。 */
  useEffect(() => {
    if (doc.state !== 'ready') return
    const save = () => {
      const structured = tab === 'structured'
      if (structured && !anchor.current) return
      saveReadingPosition(doc.id, {
        tab,
        page: structured ? anchor.current?.page || page : page,
        ordinal: structured ? anchor.current?.ordinal : undefined,
      })
    }
    const timer = setInterval(save, 2000)
    window.addEventListener('pagehide', save)
    return () => {
      clearInterval(timer)
      window.removeEventListener('pagehide', save)
      save()
    }
  }, [doc.id, doc.state, tab, page])
  function jumpToPage() {
    const total = doc.format === 'pdf' ? effectivePageCount || 0 : 0,
      target = Math.max(1, Math.min(Number(pageInput) || 1, total || Number(pageInput) || 1))
    setPage(target)
    setPageInput(String(target))
    setPdfJumpSeq((s) => s + 1)
    setHighlightOrdinal(undefined)
    anchor.current = null
    reveal.current = { page: target }
    setOrigin({ page: target })
  }
  function openPage(target: number) {
    if (doc.format !== 'pdf' || !target) return
    setPage(target)
    setPageInput(String(target))
    setPdfJumpSeq((s) => s + 1)
    anchor.current = null
    setTab('original')
  }
  function switchTab(next: string) {
    if (next === 'structured') {
      if (anchor.current) {
        const target = anchor.current
        reveal.current = { ordinal: target.ordinal }
        if (!content?.blocks.some((b: any) => b.ordinal === target.ordinal)) setOrigin({ start: target.ordinal })
      } else if (!reveal.current && page > 1) {
        reveal.current = { page }
        const firstP = content?.blocks?.[0]?.page ?? 0
        const lastP = content?.blocks?.[content.blocks.length - 1]?.page ?? 0
        if (!content?.blocks?.length || page < firstP || page > lastP) setOrigin({ page })
      }
    }
    if (next === 'original') {
      if (anchor.current) {
        setPage(anchor.current.page)
        setPageInput(String(anchor.current.page))
      }
      setPdfJumpSeq((s) => s + 1)
    }
    setTab(next)
  }
  const moreActions = (
    <details className="preview-more">
      <summary className="button" aria-label="下载与导出操作">
        导出 ▾
      </summary>
      <div className="preview-more-menu">
        <a href={`/api/documents/${doc.id}/file?download=1`}>下载原文件</a>
        <a
          className={doc.state !== 'ready' ? 'disabled' : ''}
          href={`/api/documents/${doc.id}/export`}
        >
          导出 Markdown
        </a>
        <a
          className={doc.state !== 'ready' ? 'disabled' : ''}
          href={`/api/documents/${doc.id}/export.zip`}
        >
          导出含图片 (zip)
        </a>
        {doc.format === 'epub' && (
          <button
            type="button"
            disabled={reindexing}
            onClick={async () => {
              setReindexing(true)
              try {
                await api(`/documents/${doc.id}/reindex`, {})
                notify('EPUB 索引已重建')
                refresh()
              } catch (e: any) {
                notify(e.message)
              } finally {
                setReindexing(false)
              }
            }}
          >
            {reindexing ? '重建索引中…' : '重建 EPUB 索引'}
          </button>
        )}
        {!standalone && (
          <div className="preview-more-tones" role="group" aria-label="阅读护眼底色">
            <span>底色</span>
            {(
              [
                ['white', '白纸'],
                ['sepia', '暖纸'],
                ['dark', '暗色'],
              ] as const
            ).map(([k, label]) => (
              <button
                type="button"
                key={k}
                className={tone === k ? 'active' : ''}
                onClick={() => updateTone(k)}
              >
                {label}
              </button>
            ))}
          </div>
        )}
      </div>
    </details>
  )
  const toolbarControls = (
    <>
      <div className="segmented">
        {[
          ['original', '原文'],
          ['structured', '结构内容'],
          ['info', '信息'],
          ['attachments', '附件与笔记'],
        ].map(([k, v]) => (
          <button key={k} className={tab === k ? 'active' : ''} onClick={() => switchTab(k)}>
            {v}
          </button>
        ))}
      </div>
      <button
        className={outlineOpen ? 'active-toggle' : ''}
        disabled={!content}
        onClick={() => setOutlineOpen(!outlineOpen)}
      >
        目录
      </button>
      {tab === 'structured' && (
        <button
          type="button"
          className={renderMath ? 'active-toggle' : ''}
          title="切换轻量公式排版／纯源码视图（复制时始终保留原始 LaTeX 文本）"
          onClick={toggleRenderMath}
        >
          {renderMath ? '公式：排版' : '公式：源码'}
        </button>
      )}
      {tab === 'original' && doc.format === 'pdf' && nativePdfSupported && (
        <button
          type="button"
          className={streamPdf ? 'active-toggle' : ''}
          title="切换按页流式加载（仅加载当前前 2 页至后 10 页，大幅节省远程访问流量）"
          onClick={toggleStreamPdf}
        >
          {streamPdf ? '流式：开' : '流式省流'}
        </button>
      )}
      {doc.format === 'pdf' && effectivePageCount ? (
        <span className="page-jump">
          <input
            aria-label="跳转页码"
            inputMode="numeric"
            value={pageInput}
            onChange={(e) => setPageInput(e.target.value.replace(/\D/g, '').slice(0, 6))}
            onKeyDown={(e) => {
              if (e.key === 'Enter') jumpToPage()
            }}
          />
          <span className="page-total">/ 共 {effectivePageCount} 页</span>
          <button onClick={jumpToPage}>跳转</button>
        </span>
      ) : null}
      {standalone && (
        <div className="segmented reader-tone-switch" role="group" aria-label="阅读护眼底色">
          {(
            [
              ['white', '白纸'],
              ['sepia', '暖纸'],
              ['dark', '暗色'],
            ] as const
          ).map(([k, label]) => (
            <button
              type="button"
              key={k}
              className={tone === k ? 'active' : ''}
              onClick={() => updateTone(k)}
            >
              {label}
            </button>
          ))}
        </div>
      )}
      {standalone && onOpenSearch && (
        <button
          type="button"
          title="跨全库正文与笔记全文检索 (Ctrl+K / ⌘K)"
          onClick={onOpenSearch}
        >
          ⌕ 检索
        </button>
      )}
      {moreActions}
    </>
  )
  return (
    <section className={'preview tone-' + tone + (standalone ? ' standalone' : '')}>
      {standalone ? (
        <header className="preview-standalone-bar">
          <div className="preview-standalone-title">
            <a className="button preview-back" href="/" title="返回文献库">
              ← 文献库
            </a>
            <span className={'badge ' + doc.format}>{doc.format.toUpperCase()}</span>
            <h1 title={doc.title}>{doc.title}</h1>
          </div>
          <div className="preview-standalone-controls">{toolbarControls}</div>
        </header>
      ) : (
        <>
          <header className="preview-heading">
            <div className="preview-heading-title">
              <span className={'badge ' + doc.format}>{doc.format.toUpperCase()}</span>
              <h2 title={doc.title}>{doc.title}</h2>
            </div>
            <div className="preview-heading-actions">
              <a
                className="button preview-open-tab"
                href={readerHref(doc.id, tab, page, anchor.current?.ordinal ?? highlightOrdinal)}
                target="_blank"
                rel="noopener noreferrer"
                title="在新标签页全屏阅读（保留当前视图和页码）"
              >
                ↗ 新标签阅读
              </a>
              {onClose && (
                <button className="preview-close" aria-label="收起预览" title="收起预览" onClick={onClose}>
                  ×
                </button>
              )}
            </div>
          </header>
          <div className="preview-toolbar">{toolbarControls}</div>
        </>
      )}
      <div className="preview-body">
        <div className="document-surface">
          {tab === 'original' ? (
            doc.format === 'pdf' ? (
              streamPdf ? (
                <PdfStreamViewer
                  key={doc.id}
                  docId={doc.id}
                  hash={doc.hash}
                  initialPageCount={effectivePageCount}
                  activePage={page}
                  jumpSeq={pdfJumpSeq}
                  onVisiblePageChange={(nextP) => {
                    setPage(nextP)
                    setPageInput(String(nextP))
                    anchor.current = null
                    reveal.current = null
                  }}
                  onMetaPageCount={(cnt) => {
                    if (cnt > 0) setDetectedPageCount(cnt)
                  }}
                />
              ) : (
                <iframe
                  key={doc.id + ':' + page}
                  title="PDF 原文预览"
                  src={`/api/documents/${doc.id}/file${doc.hash ? `?h=${doc.hash.slice(0, 12)}` : ''}#page=${page}&view=FitH`}
                />
              )
            ) : (
              <EpubPreview id={doc.id} hash={doc.hash} targetHref={epubTarget} />
            )
          ) : tab === 'attachments' ? (
            <Suspense fallback={<p>正在加载附件…</p>}>
              <Attachments key={doc.id} documentId={doc.id} notify={notify} />
            </Suspense>
          ) : tab === 'structured' ? (
            <div className="structured" ref={structuredRef} onCopy={handleStructuredCopy}>
              <div className="structured-inner">
                {doc.state !== 'ready' ? (
                  <p>原文件已保存，结构内容等待解析完成。</p>
                ) : error ? (
                  <p className="error">{error}</p>
                ) : (
                  <>
                    {content?.prev != null && (
                      <AutoContinue
                        key={'prev:' + doc.id + ':' + JSON.stringify(origin) + ':' + doc.content_hash}
                        direction="up"
                        cursorKey={String(content.prev)}
                        onLoad={async (signal) => {
                          const p = content.prev,
                            r = await api(
                              `/documents/${doc.id}/read?beforeOrdinal=${p}`,
                              undefined,
                              'GET',
                              signal,
                            )
                          if (signal.aborted) return
                          const root = structuredRef.current
                          if (root && r.blocks?.length) prependAnchorRef.current = { scrollHeight: root.scrollHeight }
                          setContent((current: any) => ({
                            ...current,
                            blocks: [...(r.blocks ?? []), ...(current?.blocks ?? [])],
                            prev: r.prev ?? null,
                          }))
                        }}
                      />
                    )}
                    {content?.blocks.map((b: any, index: number) => {
                      const prevPage = index > 0 ? content.blocks[index - 1]?.page : undefined
                      const showPageDivider = b.page && b.page !== prevPage
                      return (
                        <div key={b.id + ':' + b.charOffset}>
                          {showPageDivider && (
                            <div className="page-divider">
                              {doc.format === 'pdf' ? (
                                <button
                                  className="page-chip"
                                  title="在原文中打开这一页"
                                  onClick={() => openPage(b.page)}
                                >
                                  第 {b.page} 页
                                </button>
                              ) : (
                                <span>第 {b.page} 页</span>
                              )}
                            </div>
                          )}
                          <section
                            className={'block ' + b.type + (highlightOrdinal === b.ordinal ? ' jump-highlight' : '')}
                            data-ordinal={b.ordinal}
                            data-page={b.page || 0}
                          >
                            <span className="block-ordinal" title={`段落 ${b.ordinal}`}>
                              ¶{b.ordinal}
                            </span>
                            {b.type === 'image' && b.assetPath?.startsWith('sha256/') && (
                              <img
                                alt={b.text || '文献图片'}
                                src={`/api/documents/${doc.id}/assets/${b.assetPath.slice(7)}`}
                              />
                            )}
                            <StructuredBlockBody block={b} renderMath={renderMath} />
                            <CopyBlockButton text={b.text} />
                          </section>
                        </div>
                      )
                    })}
                    {content?.next && (
                      <AutoContinue
                        key={doc.id + ':' + JSON.stringify(origin) + ':' + doc.content_hash}
                        cursorKey={JSON.stringify(content.next)}
                        onLoad={async (signal) => {
                          const n = content.next,
                            r = await api(
                              `/documents/${doc.id}/read?startOrdinal=${n.startOrdinal}&charOffset=${n.charOffset}`,
                              undefined,
                              'GET',
                              signal,
                            )
                          if (!signal.aborted)
                            setContent((current: any) => ({
                              ...current,
                              blocks: [...current.blocks, ...r.blocks],
                              next: r.next,
                            }))
                        }}
                      />
                    )}
                  </>
                )}
              </div>
            </div>
          ) : (
            <div className="info-form">
              <p>
                <span className={'badge ' + doc.state}>{stateLabels[doc.state]}</span> ·{' '}
                <DocumentFolderBadges folders={state.folders} doc={doc} />
              </p>
              <button onClick={() => setFoldersOpen(true)}>管理此文献分类</button>
              <label>
                文献标题
                <input value={title} onChange={(e) => setTitle(e.target.value)} />
              </label>
              <label>
                作者
                <input
                  value={authors}
                  placeholder="多个作者用逗号分隔；留空表示未填写"
                  onChange={(e) => setAuthors(e.target.value)}
                />
              </label>
              <button onClick={() => save('metadata')}>保存标题与作者</button>
              <hr />
              <label>
                文献概要
                <textarea
                  rows={7}
                  maxLength={4000}
                  placeholder="暂无概要，可手动填写或授权 AI 阅读后保存。"
                  value={summary}
                  onChange={(e) => setSummary(e.target.value)}
                />
              </label>
              {doc.summary && (
                <small>
                  {doc.summary.source === 'ai' ? 'AI 撰写' : '手动编辑'} · {date(doc.summary.updatedAt)}
                  {doc.summary.stale ? ' · 原文已变化，概要待复核' : ''}
                </small>
              )}
              <button disabled={!summary.trim()} onClick={() => save('summary')}>
                保存概要
              </button>
              <p className="muted">
                概要独立于原文保存。标题、作者和概要的修改会同步显示在所有引用此文献的书单中。
              </p>
              <dl>
                <dt>原文件</dt>
                <dd>{doc.filename}</dd>
                <dt>页数</dt>
                <dd>{doc.page_count ?? '—'}</dd>
              </dl>
              <hr />
              <Suspense fallback={<p>正在加载附件…</p>}>
                <Attachments key={doc.id} documentId={doc.id} notify={notify} />
              </Suspense>
              <hr />
              <button onClick={async () => setHistory(await api(`/documents/${doc.id}/history`))}>
                查看修改记录
              </button>
              {history && (
                <div>
                  {history.length ? (
                    history.map((h) => (
                      <details key={h.id}>
                        <summary>
                          {date(h.time)} · {h.action} · {h.actor === 'browser' ? '浏览器' : h.actor}
                        </summary>
                        <pre>
                          {JSON.stringify(
                            { before: JSON.parse(h.before_json), after: JSON.parse(h.after_json) },
                            null,
                            2,
                          )}
                        </pre>
                      </details>
                    ))
                  ) : (
                    <p>暂无修改记录</p>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
        {outlineOpen && (
          <aside className="outline">
            {doc.summary && (
              <details open>
                <summary>已有文献概要</summary>
                <p>{doc.summary.text}</p>
                <small>此概要不是原文证据</small>
              </details>
            )}
            {content?.outline.map((o: any) => (
              <button
                key={o.id}
                style={{ paddingLeft: 10 + Math.min(o.depth, 5) * 9 }}
                onClick={() => {
                  const target = Math.max(1, o.page || 1)
                  setOrigin({ start: o.startOrdinal })
                  setPage(target)
                  setPageInput(String(target))
                  anchor.current = null
                  if (doc.format === 'pdf') {
                    reveal.current = { ordinal: o.startOrdinal }
                    setPdfJumpSeq((s) => s + 1)
                  } else if (doc.format === 'epub') {
                    if (tab === 'original' && o.href) {
                      setEpubTarget((prev) => ({ href: o.href, seq: (prev?.seq ?? 0) + 1 }))
                    } else {
                      setTab('structured')
                    }
                  }
                }}
              >
                {o.title}
                <small>
                  {o.printPage ? 'P. ' + o.printPage : o.page ? (doc.format === 'epub' ? 'Ch. ' + o.page : 'P. ' + o.page) : ''}
                </small>
              </button>
            ))}
          </aside>
        )}
      </div>
      {foldersOpen && (
        <DocumentFoldersDialog
          state={state}
          documents={[doc]}
          onClose={() => setFoldersOpen(false)}
          onDone={refresh}
          notify={notify}
        />
      )}
    </section>
  )
}
const LIBRARY_VIEW_KEY = 'literature-reader:library-view:v1'

function readLibraryView(): 'covers' | 'list' {
  try {
    return localStorage.getItem(LIBRARY_VIEW_KEY) === 'list' ? 'list' : 'covers'
  } catch {
    return 'covers'
  }
}

export function Library({
  state,
  filter,
  refresh,
  notify,
  openImport,
  onOpenSets,
  onEditSet,
  onOpenKeys,
  jumpRequest,
}: {
  state: Snapshot
  filter: { kind: string; id: string }
  refresh: () => void
  notify: (s: string) => void
  openImport: () => void
  onOpenSets?: () => void
  onEditSet?: (set: any) => void
  onOpenKeys?: () => void
  jumpRequest?: { seq: number; docId: string; page?: number; tab?: string; ordinal?: number } | null
}) {
  const [query, setQuery] = useState(''),
    [selected, setSelected] = useState<string[]>([]),
    [preview, setPreview] = useState<string | null>(loadOpenDocument),
    [previewJump, setPreviewJump] = useState<{ page?: number; tab?: string; ordinal?: number } | null>(null),
    [limit, setLimit] = useState(80),
    [moveOpen, setMoveOpen] = useState(false),
    [setOpen, setSetOpen] = useState(false),
    [targetSet, setTargetSet] = useState(''),
    [listWidth, setListWidth] = useState(430),
    [viewMode, setViewMode] = useState<'covers' | 'list'>(readLibraryView),
    [removingFromSet, setRemovingFromSet] = useState<string | null>(null)

  useEffect(() => {
    if (!jumpRequest) return
    setPreview(jumpRequest.docId)
    setPreviewJump({ page: jumpRequest.page, tab: jumpRequest.tab, ordinal: jumpRequest.ordinal })
  }, [jumpRequest?.seq])
  useEffect(() => {
    saveOpenDocument(preview)
  }, [preview])
  // Reopening a document (or reloading after a service restart) resumes at the last reading position.
  const restored = useMemo(
    () => (previewJump || !preview ? null : loadReadingPosition(preview)),
    [preview, previewJump],
  )
  const effectiveJump = previewJump ?? (restored ? { tab: restored.tab, page: restored.page, ordinal: restored.ordinal } : null)

  function switchViewMode(next: 'covers' | 'list') {
    setViewMode(next)
    try {
      localStorage.setItem(LIBRARY_VIEW_KEY, next)
    } catch {
      // Ignore storage failures.
    }
  }
  const host = useRef<HTMLDivElement>(null)
  const set = filter.kind === 'set' ? state.sets.find((s) => s.id === filter.id) : undefined,
    docs = state.documents.filter(
      (d) =>
        (filter.kind === 'set'
          ? set?.documentIds.includes(d.id)
          : inDocumentFolder(state.folders, d, filter.id)) &&
        (d.title + ' ' + d.authors).toLowerCase().includes(query.toLowerCase()),
    ),
    doc = state.documents.find((d) => d.id === preview)
  const checked = docs.filter((d) => selected.includes(d.id)).length
  const setKeys = set ? state.keys.filter((k) => k.effectiveSetIds.includes(set.id)) : []

  async function removeFromCurrentSet(docIds: string[]) {
    if (!set || !docIds.length) return
    const drop = new Set(docIds)
    const nextIds = set.documentIds.filter((id: string) => !drop.has(id))
    setRemovingFromSet(docIds.length === 1 ? docIds[0] : '__batch__')
    try {
      await api(
        '/sets/' + set.id,
        { name: set.name, folderId: set.folder_id, documentIds: nextIds },
        'PUT',
      )
      setSelected((prev) => prev.filter((id) => !drop.has(id)))
      if (preview && drop.has(preview)) setPreview(null)
      refresh()
      notify(
        docIds.length === 1
          ? `已从「${set.name}」移出，原文献保留`
          : `已从「${set.name}」移出 ${docIds.length} 篇文献，原文献保留`,
      )
    } catch (e) {
      notify((e as Error).message)
    } finally {
      setRemovingFromSet(null)
    }
  }

  return (
    <>
      <div className="library" ref={host} style={{ '--list-width': `${listWidth}px` } as any}>
        <section
          className={
            'document-list ' + (!doc ? 'expanded ' : '') + (selected.length > 0 ? 'selecting' : '')
          }
        >
          {set && (
            <div className="set-banner">
              <div className="set-banner-meta">
                {onOpenSets && (
                  <button type="button" className="swiss-link" onClick={onOpenSets}>
                    ← 全部书单
                  </button>
                )}
                <span className="swiss-tag">
                  {set.folder_id ? folderPath(state.setFolders, set.folder_id) : '未分类书单'}
                </span>
                <span className="set-banner-count">{set.documentIds.length} VOLUMES</span>
                <span className="set-banner-keys">
                  {setKeys.length > 0 ? (
                    onOpenKeys ? (
                      <button type="button" className="swiss-link-accent" onClick={onOpenKeys}>
                        授权密钥：{setKeys.map((k) => k.name).join('、')}
                      </button>
                    ) : (
                      <span>授权密钥：{setKeys.map((k) => k.name).join('、')}</span>
                    )
                  ) : onOpenKeys ? (
                    <button type="button" className="swiss-link" onClick={onOpenKeys}>
                      未绑定密钥 · 去授权
                    </button>
                  ) : (
                    <span className="muted">未绑定密钥</span>
                  )}
                </span>
              </div>
              {onEditSet && (
                <button type="button" className="swiss-link" onClick={() => onEditSet(set)}>
                  编辑书单
                </button>
              )}
            </div>
          )}
          <div className="list-controls">
            <div className="list-controls-bar">
              <input
                aria-label="搜索文献"
                placeholder="搜索标题或作者…"
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value)
                  setLimit(80)
                }}
              />
              <span className="muted list-count">{docs.length} VOLUMES</span>
              {!doc && (
                <div className="segmented library-view-toggle" role="group" aria-label="文献视图切换">
                  <button
                    type="button"
                    className={viewMode === 'covers' ? 'active' : ''}
                    onClick={() => switchViewMode('covers')}
                  >
                    书架
                  </button>
                  <button
                    type="button"
                    className={viewMode === 'list' ? 'active' : ''}
                    onClick={() => switchViewMode('list')}
                  >
                    平铺
                  </button>
                </div>
              )}
              <label className="check list-select-all">
                <input
                  type="checkbox"
                  aria-label="全选当前列表"
                  checked={!!docs.length && checked === docs.length}
                  onChange={(e) =>
                    setSelected(
                      e.target.checked
                        ? [...new Set([...selected, ...docs.map((d) => d.id)])]
                        : selected.filter((id) => !docs.some((d) => d.id === id)),
                    )
                  }
                />
                全选
              </label>
            </div>
            {selected.length > 0 && (
              <div className="selection-toolbar">
                <span>已选 {selected.length}</span>
                <button onClick={() => setMoveOpen(true)}>管理分类</button>
                <button onClick={() => setSetOpen(true)}>加入书单</button>
                {set && (
                  <button
                    disabled={removingFromSet !== null}
                    onClick={() => void removeFromCurrentSet(selected)}
                  >
                    从本书单移出
                  </button>
                )}
                <DeleteAction
                  label="从文献库移除"
                  description={
                    <>
                      <p>将以下 {selected.length} 篇文献移出文献库及所有书单。其他文献引用的附件不受影响。</p>
                      <ul>
                        {selected.map((id) => (
                          <li key={id}>{state.documents.find((d) => d.id === id)?.title ?? id}</li>
                        ))}
                      </ul>
                      <p>
                        原文件、解析结果和附件保留在磁盘，可重新导入原文件恢复文献；原书单关系不会自动恢复。本操作不释放磁盘空间。
                      </p>
                    </>
                  }
                  action={() =>
                    api('/documents/remove', { documentIds: selected, policy: 'remove_from_library' })
                  }
                  onDone={() => {
                    setSelected([])
                    setPreview(null)
                    refresh()
                  }}
                  onError={notify}
                />
                <button onClick={() => setSelected([])}>取消</button>
              </div>
            )}
          </div>
          <div className="list-scroll">
            {docs.length ? (
              <div
                className={
                  'book-grid ' +
                  (doc ? 'single-col' : viewMode === 'list' ? 'flat-list' : 'two-col')
                }
              >
                {docs.slice(0, limit).map((d) => {
                  const isChecked = selected.includes(d.id)
                  const isFlat = !doc && viewMode === 'list'
                  const folderNames = documentFolderIds(d)
                    .map((fid) => {
                      const f = state.folders.find((item) => item.id === fid)
                      return f ? f.name : ''
                    })
                    .filter(Boolean)
                  const subParts = [
                    d.authors || '',
                    !isFlat && d.page_count ? `${d.page_count} 页` : '',
                    filter.kind !== 'folder' || filter.id === 'all' ? folderNames.join(' / ') : '',
                  ].filter(Boolean)
                  return (
                    <article
                      key={d.id}
                      className={
                        'book-entry ' +
                        (isFlat ? 'flat ' : '') +
                        (preview === d.id ? 'active ' : '') +
                        (isChecked ? 'checked' : '')
                      }
                    >
                      <input
                        className="book-check"
                        aria-label={`选择 ${d.title}`}
                        type="checkbox"
                        checked={isChecked}
                        onChange={(e) =>
                          setSelected(
                            e.target.checked ? [...selected, d.id] : selected.filter((id) => id !== d.id),
                          )
                        }
                      />
                      <button
                        type="button"
                        className="book-open"
                        onClick={() => {
                          setPreviewJump(null)
                          setPreview(d.id)
                        }}
                      >
                        <BookCover doc={d} />
                        <span className="book-body">
                          <strong className="book-title" title={d.title}>
                            {d.title}
                          </strong>
                          {subParts.length > 0 && (
                            <span className="book-sub" title={subParts.join(' · ')}>
                              {subParts.join(' · ')}
                            </span>
                          )}
                          {(d.state !== 'ready' ||
                            d.summary ||
                            (d.zotero && !d.zotero.currentVersion)) && (
                            <span className="book-flags">
                              {d.state !== 'ready' && (
                                <span className={'badge ' + d.state}>{stateLabels[d.state]}</span>
                              )}
                              {d.zotero && !d.zotero.currentVersion && (
                                <span className="badge">旧版本</span>
                              )}
                              {d.summary && <span className="swiss-tag">有概要</span>}
                            </span>
                          )}
                        </span>
                        {isFlat && (
                          <span className="book-flat-meta">
                            {d.page_count ? `${d.page_count} p.` : d.format.toUpperCase()}
                          </span>
                        )}
                      </button>
                      <div className="book-entry-actions">
                        <a
                          className="document-new-tab"
                          href={readerHref(d.id)}
                          target="_blank"
                          rel="noopener noreferrer"
                          title="在新标签页全屏阅读"
                          aria-label={`在新标签页阅读 ${d.title}`}
                        >
                          ↗
                        </a>
                        {set && (
                          <button
                            type="button"
                            className="book-remove-set"
                            disabled={removingFromSet === d.id}
                            title="从当前书单移出（保留原文献）"
                            aria-label={`从当前书单移出 ${d.title}`}
                            onClick={() => void removeFromCurrentSet([d.id])}
                          >
                            ×
                          </button>
                        )}
                      </div>
                    </article>
                  )
                })}
              </div>
            ) : (
              <div className="empty-state">
                <span className="empty-symbol">▤</span>
                <h2>{query ? '没有匹配的文献' : set ? '这份书单还没有文献' : '这里还没有文献'}</h2>
                <p>
                  {set
                    ? '点右上角「增删书目」，从文献库或 Zotero 目录中挑选书籍。'
                    : '导入 PDF 或 EPUB，再按分类和书单整理。'}
                </p>
                {set && onEditSet ? (
                  <button className="primary" onClick={() => onEditSet(set)}>
                    增删书目
                  </button>
                ) : (
                  <button onClick={openImport}>导入文献</button>
                )}
              </div>
            )}
            {docs.length > limit && (
              <button className="load-more" onClick={() => setLimit(limit + 80)}>
                继续显示（剩余 {docs.length - limit}）
              </button>
            )}
          </div>
        </section>
        {doc && (
          <>
            <div
              className="resize-handle"
              role="separator"
              aria-label="调整列表宽度"
              aria-orientation="vertical"
              tabIndex={0}
              onKeyDown={(e) => {
                if (e.key === 'ArrowLeft') setListWidth(Math.max(320, listWidth - 20))
                if (e.key === 'ArrowRight')
                  setListWidth(Math.min((host.current?.clientWidth ?? 1000) - 340, listWidth + 20))
              }}
              onPointerDown={(e) => {
                e.currentTarget.setPointerCapture(e.pointerId)
              }}
              onPointerMove={(e) => {
                if (e.currentTarget.hasPointerCapture(e.pointerId) && host.current)
                  setListWidth(
                    Math.max(
                      320,
                      Math.min(
                        host.current.clientWidth - 340,
                        e.clientX - host.current.getBoundingClientRect().left,
                      ),
                    ),
                  )
              }}
            />
            <Preview
              key={doc.id + ':' + (effectiveJump ? `${effectiveJump.tab ?? ''}:${effectiveJump.page ?? ''}:${effectiveJump.ordinal ?? ''}` : '')}
              doc={doc}
              state={state}
              refresh={refresh}
              notify={notify}
              initialTab={effectiveJump?.tab}
              initialPage={effectiveJump?.page}
              initialOrdinal={effectiveJump?.ordinal}
              quietRestore={!previewJump && !!restored}
              onClose={() => {
                setPreviewJump(null)
                setPreview(null)
              }}
            />
          </>
        )}
      </div>
      {moveOpen && (
        <DocumentFoldersDialog
          state={state}
          documents={state.documents.filter((d) => selected.includes(d.id))}
          onClose={() => setMoveOpen(false)}
          onDone={refresh}
          notify={notify}
        />
      )}
      {setOpen && (
        <Modal title="加入书单" onClose={() => setSetOpen(false)}>
          <div className="modal-body">
            <select value={targetSet} onChange={(e) => setTargetSet(e.target.value)}>
              <option value="">请选择书单</option>
              {state.sets.map((s) => (
                <option value={s.id} key={s.id}>
                  {folderPath(state.setFolders, s.folder_id)} / {s.name}
                </option>
              ))}
            </select>
            <FolderIndex
              folders={state.setFolders}
              sets={state.sets}
              roots={[]}
              value={targetSet}
              onChange={setTargetSet}
              label="按书单文件夹索引"
            />
            <p className="muted">不会复制文件；已在书单中的文献会自动去重。</p>
          </div>
          <footer>
            <button onClick={() => setSetOpen(false)}>取消</button>
            <button
              className="primary"
              disabled={!targetSet}
              onClick={async () => {
                try {
                  const s = state.sets.find((s) => s.id === targetSet)
                  await api(
                    '/sets/' + s.id,
                    {
                      name: s.name,
                      folderId: s.folder_id,
                      documentIds: [...new Set([...s.documentIds, ...selected])],
                    },
                    'PUT',
                  )
                  refresh()
                  setSetOpen(false)
                  notify('已加入书单')
                } catch (e) {
                  notify((e as Error).message)
                }
              }}
            >
              加入
            </button>
          </footer>
        </Modal>
      )}
    </>
  )
}
