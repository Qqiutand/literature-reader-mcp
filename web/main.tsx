import React, { useCallback, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import {
  api,
  bootstrap,
  empty,
  fetchState,
  folderPath,
  inFolder,
  documentFolderIds,
  readCachedState,
  type Snapshot,
} from './api.ts'
import { Modal } from './components.tsx'
import { ImportDialog, Library, Preview, readerHref } from './Library.tsx'
import { SearchModal } from './SearchModal.tsx'
import { Approvals, Jobs, KeysPage, SetEditor, SetsPage, Settings } from './Management.tsx'
import './style.css'
import { SetFolderEditor } from './SetFolders.tsx'
import { FolderSelect } from './FolderSelect.tsx'
import DeleteAction from './DeleteAction.tsx'
import { FolderTree, readCollapsedFolders, collapsedFoldersStorageKey } from './FolderTree.tsx'
import { SidebarResizeHandle, useSidebarWidth } from './SidebarResize.tsx'
import { loadLibraryFilter, saveLibraryFilter } from './readingPosition.ts'

function App() {
  const initialParams = new URLSearchParams(location.search)
  const standaloneDocId = initialParams.get('doc')
  const standaloneTab = initialParams.get('tab') ?? undefined
  const standalonePage = Number(initialParams.get('page')) || 1
  const rawOrdinal = initialParams.get('ordinal')
  const standaloneOrdinal =
    rawOrdinal !== null && rawOrdinal !== '' && Number.isFinite(Number(rawOrdinal))
      ? Math.max(0, Math.floor(Number(rawOrdinal)))
      : undefined
  const [initialCache] = useState(readCachedState)
  const [state, setState] = useState<Snapshot>(initialCache.snapshot),
    [boot, setBoot] = useState<any>(),
    [loaded, setLoaded] = useState(initialCache.cached),
    [installPrompt, setInstallPrompt] = useState<any>(null),
    [view, setView] = useState(initialParams.get('view') === 'approvals' ? 'approvals' : 'library'),
    [filter, setFilter] = useState<{ kind: string; id: string }>(
      () => loadLibraryFilter() ?? { kind: 'folder', id: 'all' },
    ),
    [lastDocFolder, setLastDocFolder] = useState('all'),
    [setFolderScope, setSetFolderScope] = useState('all'),
    [collapsedSetFolders, setCollapsedSetFolders] = useState<Set<string>>(() => new Set()),
    [toast, setToast] = useState(''),
    [importing, setImporting] = useState(false),
    [searchOpen, setSearchOpen] = useState(false),
    [jumpRequest, setJumpRequest] = useState<{
      seq: number
      docId: string
      page?: number
      tab?: string
      ordinal?: number
    } | null>(null),
    [editingSet, setEditingSet] = useState<any>(),
    [folderEditor, setFolderEditor] = useState<any>(),
    [editingSetFolder, setSetFolderEditor] = useState<any>(),
    [folderName, setFolderName] = useState(''),
    [parent, setParent] = useState(''),
    [sidebar, setSidebar] = useState(true),
    [collapsedFolders, setCollapsedFolders] = useState(readCollapsedFolders)
  const sidebarSize = useSidebarWidth()
  useEffect(() => {
    saveLibraryFilter(filter)
  }, [filter])
  useEffect(() => {
    // A remembered folder or booklist may have been deleted since the last visit.
    if (!loaded || filter.id === 'all' || filter.id === 'none') return
    const exists =
      filter.kind === 'set'
        ? state.sets.some((s) => s.id === filter.id)
        : state.folders.some((f) => f.id === filter.id)
    if (!exists) setFilter({ kind: 'folder', id: 'all' })
  }, [loaded, filter, state.sets, state.folders])
  useEffect(() => {
    try {
      localStorage.setItem(collapsedFoldersStorageKey, JSON.stringify([...collapsedFolders]))
    } catch {
      // Folding still works when the browser cannot save preferences.
    }
  }, [collapsedFolders])
  const notify = useCallback((s: string) => setToast(s), []),
    refresh = useCallback((force = true) => {
      void fetchState(force)
        .then((next) => {
          if (next) setState(next)
          setLoaded(true)
        })
        .catch((e) => {
          // Network failure while the local service restarts: keep the current view and retry on the next poll.
          if (e instanceof TypeError) return
          setToast(e.message)
        })
    }, [])
  useEffect(() => {
    bootstrap()
      .then((b) => {
        setBoot(b)
        refresh(true)
      })
      .catch((e) => setToast(e.message))
  }, [refresh])
  const hasActiveJobs = state.jobs.some((j) => !['ready', 'failed'].includes(j.state))
  useEffect(() => {
    if (!boot) return
    // Fast 3s polling only while parse jobs are running; calm 15s ETag check when idle; pause when hidden.
    if (standaloneDocId && !hasActiveJobs) return
    const intervalMs = hasActiveJobs ? 3000 : 15000
    const tick = () => {
      if (document.visibilityState !== 'hidden') refresh(false)
    }
    const t = setInterval(tick, intervalMs)
    const onVis = () => {
      if (document.visibilityState === 'visible') refresh(false)
    }
    document.addEventListener('visibilitychange', onVis)
    return () => {
      clearInterval(t)
      document.removeEventListener('visibilitychange', onVis)
    }
  }, [boot, refresh, hasActiveJobs, standaloneDocId])
  useEffect(() => {
    const onBeforeInstall = (e: Event) => {
      e.preventDefault()
      setInstallPrompt(e)
    }
    const onInstalled = () => setInstallPrompt(null)
    window.addEventListener('beforeinstallprompt', onBeforeInstall)
    window.addEventListener('appinstalled', onInstalled)
    return () => {
      window.removeEventListener('beforeinstallprompt', onBeforeInstall)
      window.removeEventListener('appinstalled', onInstalled)
    }
  }, [])
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setSearchOpen((prev) => !prev)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])
  useEffect(() => {
    if (!toast) return
    const t = setTimeout(() => setToast(''), 7000)
    return () => clearTimeout(t)
  }, [toast])
  const standaloneDoc = standaloneDocId ? state.documents.find((d) => d.id === standaloneDocId) : undefined
  useEffect(() => {
    if (!standaloneDocId) return
    document.title = standaloneDoc ? `${standaloneDoc.title} · Literature Reader` : 'Literature Reader · 阅读'
  }, [standaloneDocId, standaloneDoc?.title])
  if (standaloneDocId) {
    return (
      <div className="reader-standalone">
        {standaloneDoc ? (
          <Preview
            key={standaloneDoc.id}
            doc={standaloneDoc}
            state={state}
            refresh={refresh}
            notify={notify}
            standalone
            initialTab={standaloneTab}
            initialPage={standalonePage}
            initialOrdinal={standaloneOrdinal}
            onOpenSearch={() => setSearchOpen(true)}
          />
        ) : (
          <div className="empty-state">
            <h2>{loaded ? '未找到这篇文献' : '正在加载文献…'}</h2>
            <p>{loaded ? '文献可能已被移除，或链接已失效。' : '请稍候，正在连接本地文献库。'}</p>
            <a className="button" href="/">
              ← 返回文献库
            </a>
          </div>
        )}
        {searchOpen && (
          <SearchModal
            state={state}
            onClose={() => setSearchOpen(false)}
            onJump={(target) => {
              location.href = readerHref(target.docId, target.tab, target.page, target.ordinal)
            }}
          />
        )}
        {toast && (
          <div className="toast" role="status">
            {toast}
            <button aria-label="关闭提示" onClick={() => setToast('')}>
              ×
            </button>
          </div>
        )}
      </div>
    )
  }
  const navigate = (v: string) => {
    setView(v)
    history.replaceState(null, '', v === 'approvals' ? '/?view=approvals' : '/')
  }
  const openFolder = (f: any) => {
    setFolderEditor(f)
    setFolderName(f.id ? f.name : '')
    setParent(f.parent_id ?? '')
  }
  const selectDocFolder = (id: string) => {
    setLastDocFolder(id)
    setFilter({ kind: 'folder', id })
    navigate('library')
  }
  const openBooklist = (id: string) => {
    setFilter({ kind: 'set', id })
    navigate('library')
  }
  const openSetsFolder = (folderId: string) => {
    setSetFolderScope(folderId)
    navigate('sets')
  }
  useEffect(() => {
    if (!['all', 'none'].includes(setFolderScope) && !state.setFolders.some((f) => f.id === setFolderScope))
      setSetFolderScope('all')
  }, [setFolderScope, state.setFolders])

  function renderSetFolders(parentId: string | null, depth = 0): React.ReactNode {
    const folders = state.setFolders
      .filter((f) => f.parent_id === parentId)
      .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN', { numeric: true }))
    return folders.map((f) => {
      const childFolders = state.setFolders.filter((c) => c.parent_id === f.id)
      const childSets = state.sets
        .filter((s) => s.folder_id === f.id)
        .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN', { numeric: true }))
      const hasChildren = childFolders.length > 0 || childSets.length > 0
      const expanded = !collapsedSetFolders.has(f.id)
      const active = view === 'sets' && setFolderScope === f.id
      const setCount = state.sets.filter((s) => inFolder(state.setFolders, s.folder_id, f.id)).length
      return (
        <div key={f.id} className="nav-tree-node">
          <div className={'nav-folder ' + (active ? 'active' : '')} style={{ paddingLeft: 2 + depth * 12 }}>
            {hasChildren ? (
              <button
                type="button"
                className="folder-toggle"
                aria-label={`${expanded ? '收起' : '展开'}书单目录 ${f.name}`}
                aria-expanded={expanded}
                onClick={() =>
                  setCollapsedSetFolders((prev) => {
                    const next = new Set(prev)
                    if (next.has(f.id)) next.delete(f.id)
                    else next.add(f.id)
                    return next
                  })
                }
              >
                <span aria-hidden="true">{expanded ? '▾' : '▸'}</span>
              </button>
            ) : (
              <span className="folder-toggle-placeholder" aria-hidden="true" />
            )}
            <button
              type="button"
              className="folder-nav-select"
              title={folderPath(state.setFolders, f.id)}
              onClick={() => openSetsFolder(f.id)}
            >
              <span className="folder-icon" aria-hidden="true">
                <svg width="14" height="14" viewBox="0 0 20 20" fill="none">
                  <path
                    d="M2.5 5.5h5l1.5 2h8.5v9h-15z"
                    stroke="currentColor"
                    strokeWidth="1.4"
                    strokeLinejoin="round"
                  />
                  <path d="M2.5 8h15" stroke="currentColor" strokeWidth="1.4" />
                </svg>
              </span>
              <span className="folder-name">{f.name}</span>
              <small className="folder-count">{setCount}</small>
            </button>
            <div className="folder-row-actions">
              <button
                type="button"
                className="folder-menu"
                aria-label={`编辑书单文件夹 ${f.name}`}
                title="重命名、移动或删除目录"
                onClick={() => setSetFolderEditor(f)}
              >
                ···
              </button>
              <button
                type="button"
                className="folder-menu"
                aria-label={`在 ${f.name} 创建书单`}
                title="在此目录创建书单"
                onClick={() => setEditingSet({ folder_id: f.id })}
              >
                ＋
              </button>
            </div>
          </div>
          {hasChildren && expanded && (
            <div className="nav-tree-branch" style={{ marginLeft: 10 + depth * 12 }}>
              {renderSetFolders(f.id, 0)}
              {childSets.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  title={s.name}
                  className={
                    'nav-item nav-set-leaf ' +
                    (view === 'library' && filter.kind === 'set' && filter.id === s.id ? 'active' : '')
                  }
                  onClick={() => openBooklist(s.id)}
                >
                  <span className="nav-set-glyph" aria-hidden="true">
                    ≡
                  </span>
                  <span className="nav-item-label">{s.name}</span>
                  <small>{s.documentIds.length}</small>
                </button>
              ))}
            </div>
          )}
        </div>
      )
    })
  }
  const rootBooklists = state.sets
    .filter((s) => !s.folder_id)
    .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN', { numeric: true }))

  const sidebarMode: 'books' | 'sets' | 'keys' =
    view === 'sets' || (view === 'library' && filter.kind === 'set')
      ? 'sets'
      : view === 'library'
        ? 'books'
        : 'keys'
  const pending = state.proposals.filter((p) => p.status === 'pending').length,
    processing = state.jobs.filter((j) => !['ready', 'failed'].includes(j.state)).length
  const currentSet = filter.kind === 'set' ? state.sets.find((s) => s.id === filter.id) : undefined
  const activeSetDestination = ['all', 'none'].includes(setFolderScope) ? null : setFolderScope
  const kicker =
    view === 'library'
      ? filter.kind === 'set'
        ? '02 / SET'
        : '01 / LIBRARY'
      : {
          sets: '02 / SETS',
          keys: '03 / KEYS',
          approvals: '03 / APPROVALS',
          jobs: '03 / JOBS',
          settings: '03 / SETTINGS',
        }[view] ?? ''
  const title =
    view === 'library'
      ? filter.kind === 'set'
        ? (currentSet?.name ?? '书单')
        : filter.id === 'all'
          ? '全部文献'
          : filter.id === 'none'
            ? '未分类'
            : folderPath(state.folders, filter.id)
      : view === 'sets'
        ? setFolderScope === 'all'
          ? '全部书单'
          : setFolderScope === 'none'
            ? '未分类书单'
            : folderPath(state.setFolders, setFolderScope)
        : { keys: '密钥与客户端', approvals: '待确认操作', jobs: '导入任务', settings: '设置' }[view]
  return (
    <div
      className={'app ' + (!sidebar ? 'sidebar-hidden' : '')}
      style={{ '--sidebar-width': `${sidebarSize.width}px` } as React.CSSProperties}
    >
      <aside className="sidebar" id="library-sidebar">
        <div className="brand">
          <span className="brand-mark">L</span>
          <div className="brand-copy">
            <strong>Literature Reader</strong>
            <small>文献库</small>
          </div>
        </div>
        <nav className="sidebar-modes" aria-label="主工作区切换">
          <button
            type="button"
            className={'sidebar-mode-btn ' + (sidebarMode === 'books' ? 'active' : '')}
            aria-current={sidebarMode === 'books' ? 'page' : undefined}
            onClick={() => selectDocFolder(lastDocFolder)}
          >
            文献
          </button>
          <button
            type="button"
            className={'sidebar-mode-btn ' + (sidebarMode === 'sets' ? 'active' : '')}
            aria-current={sidebarMode === 'sets' ? 'page' : undefined}
            onClick={() => navigate('sets')}
          >
            书单
          </button>
          <button
            type="button"
            className={'sidebar-mode-btn ' + (sidebarMode === 'keys' ? 'active' : '')}
            aria-current={sidebarMode === 'keys' ? 'page' : undefined}
            onClick={() => navigate('keys')}
          >
            密钥
          </button>
        </nav>
        <div className="sidebar-scroll">
          {sidebarMode === 'books' ? (
            <>
              <button
                type="button"
                className={'nav-item ' + (view === 'library' && filter.kind === 'folder' && filter.id === 'all' ? 'active' : '')}
                onClick={() => selectDocFolder('all')}
              >
                <span className="nav-glyph" aria-hidden="true">▤</span>
                <span className="nav-item-label">全部文献</span>
                <small>{state.documents.length}</small>
              </button>
              <button
                type="button"
                className={'nav-item ' + (view === 'library' && filter.kind === 'folder' && filter.id === 'none' ? 'active' : '')}
                onClick={() => selectDocFolder('none')}
              >
                <span className="nav-glyph" aria-hidden="true">▱</span>
                <span className="nav-item-label">未分类</span>
                <small>{state.documents.filter((d) => documentFolderIds(d).length === 0).length}</small>
              </button>
              <div className="row spread nav-section">
                <span>分类目录</span>
                {state.folders.some((f) => f.parent_id !== null) && (
                  <div className="folder-tree-actions" role="group" aria-label="分类目录展开与收起">
                    <button type="button" onClick={() => setCollapsedFolders(new Set())}>
                      展开
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setCollapsedFolders(new Set(state.folders.map((f) => f.parent_id).filter(Boolean)))
                      }
                    >
                      收起
                    </button>
                  </div>
                )}
                <button type="button" aria-label="创建分类" title="创建分类" onClick={() => openFolder({})}>
                  ＋
                </button>
              </div>
              <FolderTree
                folders={state.folders}
                documents={state.documents}
                selectedId={view === 'library' && filter.kind === 'folder' ? filter.id : undefined}
                collapsed={collapsedFolders}
                onToggle={(id) =>
                  setCollapsedFolders((previous) => {
                    const next = new Set(previous)
                    if (next.has(id)) next.delete(id)
                    else next.add(id)
                    return next
                  })
                }
                onSelect={(id) => selectDocFolder(id)}
                onEdit={openFolder}
                onCreateChild={(id) => {
                  setCollapsedFolders((previous) => {
                    const next = new Set(previous)
                    next.delete(id)
                    return next
                  })
                  openFolder({ parent_id: id })
                }}
              />
            </>
          ) : sidebarMode === 'sets' ? (
            <>
              <button
                type="button"
                className={'nav-item ' + (view === 'sets' && setFolderScope === 'all' ? 'active' : '')}
                onClick={() => openSetsFolder('all')}
              >
                <span className="nav-glyph" aria-hidden="true">≡</span>
                <span className="nav-item-label">全部书单</span>
                <small>{state.sets.length}</small>
              </button>
              <button
                type="button"
                className={'nav-item ' + (view === 'sets' && setFolderScope === 'none' ? 'active' : '')}
                onClick={() => openSetsFolder('none')}
              >
                <span className="nav-glyph" aria-hidden="true">▱</span>
                <span className="nav-item-label">未分类书单</span>
                <small>{state.sets.filter((s) => !s.folder_id).length}</small>
              </button>
              <div className="row spread nav-section">
                <span>书单目录</span>
                <div className="folder-tree-actions">
                  <button
                    type="button"
                    aria-label="侧栏创建书单文件夹"
                    title={activeSetDestination ? '在当前目录下新建子文件夹' : '创建书单文件夹'}
                    onClick={() => setSetFolderEditor({ parent_id: activeSetDestination })}
                  >
                    ＋ 文件夹
                  </button>
                  <button
                    type="button"
                    aria-label="创建书单"
                    title="新建书单"
                    onClick={() => setEditingSet({ folder_id: activeSetDestination })}
                  >
                    ＋
                  </button>
                </div>
              </div>
              {state.setFolders.length > 0 && renderSetFolders(null)}
              {rootBooklists.length > 0 && (
                <>
                  <div className="row spread nav-section">
                    <span>直属书单</span>
                    <small>{rootBooklists.length}</small>
                  </div>
                  {rootBooklists.map((s) => (
                    <button
                      key={s.id}
                      type="button"
                      title={s.name}
                      className={
                        'nav-item nav-set-leaf ' +
                        (view === 'library' && filter.kind === 'set' && filter.id === s.id ? 'active' : '')
                      }
                      onClick={() => openBooklist(s.id)}
                    >
                      <span className="nav-set-glyph" aria-hidden="true">
                        ≡
                      </span>
                      <span className="nav-item-label">{s.name}</span>
                      <small>{s.documentIds.length}</small>
                    </button>
                  ))}
                </>
              )}
              {!state.setFolders.length && !state.sets.length && (
                <p className="sidebar-empty-hint">点上方 ＋ 创建书单或文件夹。</p>
              )}
            </>
          ) : (
            <>
              <div className="row spread nav-section">
                <span>访问控制与系统</span>
              </div>
              {[
                ['keys', '⌘', '密钥与客户端', state.keys.length],
                ['approvals', '✓', '待确认操作', pending],
                ['jobs', '↓', '导入任务', processing],
                ['settings', '⚙', '系统设置', 0],
              ].map(([id, icon, text, count]) => (
                <button
                  type="button"
                  key={id}
                  className={'nav-item ' + (view === id ? 'active' : '')}
                  title={text as string}
                  aria-label={text as string}
                  onClick={() => navigate(id as string)}
                >
                  <span className="nav-glyph" aria-hidden="true">{icon}</span>
                  <span className="nav-item-label">{text}</span>
                  {Number(count) > 0 && <small className={id === 'approvals' ? 'count' : ''}>{count}</small>}
                </button>
              ))}
            </>
          )}
        </div>
        <div className="sidebar-bottom">
          <div className="sidebar-foot-row">
            <button
              type="button"
              className={'sidebar-foot-btn ' + (view === 'approvals' ? 'active' : '')}
              onClick={() => navigate('approvals')}
            >
              <span>待确认</span>
              {pending > 0 && <small className="count">{pending}</small>}
            </button>
            <button
              type="button"
              className={'sidebar-foot-btn ' + (view === 'jobs' ? 'active' : '')}
              onClick={() => navigate('jobs')}
            >
              <span>任务</span>
              {processing > 0 && <small className="count">{processing}</small>}
            </button>
            <button
              type="button"
              className={'sidebar-foot-btn ' + (view === 'settings' ? 'active' : '')}
              onClick={() => navigate('settings')}
            >
              <span>⚙ 设置</span>
            </button>
            {installPrompt && (
              <button
                type="button"
                className="sidebar-foot-btn install-pwa-btn"
                title="安装为本地桌面应用（带离线静态缓存）"
                onClick={async () => {
                  try {
                    await installPrompt.prompt()
                    await installPrompt.userChoice
                  } catch {
                    // Ignore dismissed prompt.
                  } finally {
                    setInstallPrompt(null)
                  }
                }}
              >
                <span>↓ 桌面端</span>
              </button>
            )}
          </div>
          {!boot && <small>正在连接服务</small>}
        </div>
      </aside>
      {sidebar && sidebarSize.resizable && <SidebarResizeHandle {...sidebarSize} />}
      <main>
        <header className="topbar">
          <div className="row topbar-title">
            <button className="collapse-sidebar" aria-label="切换侧栏" onClick={() => setSidebar(!sidebar)}>
              ☰
            </button>
            {kicker && <span className="topbar-kicker">{kicker}</span>}
            <h1 title={title}>{title}</h1>
          </div>
          <div className="row topbar-actions">
            <button
              type="button"
              className="topbar-search-btn"
              title="跨全库正文与笔记全文检索 (Ctrl+K / ⌘K)"
              onClick={() => setSearchOpen(true)}
            >
              <span>⌕ 全文检索</span>
              <kbd>Ctrl K</kbd>
            </button>
            {view === 'library' && filter.kind === 'set' && currentSet && (
              <button onClick={() => setEditingSet(currentSet)}>增删书目</button>
            )}
            {view === 'sets' ? (
              <button className="primary" onClick={() => setEditingSet({ folder_id: activeSetDestination })}>
                ＋ 新建书单
              </button>
            ) : (
              <button className="primary" onClick={() => setImporting(true)}>
                ＋ 导入文献
              </button>
            )}
          </div>
        </header>
        {view === 'library' ? (
          <Library
            state={state}
            filter={filter}
            refresh={refresh}
            notify={notify}
            openImport={() => setImporting(true)}
            onOpenSets={() => navigate('sets')}
            onEditSet={(s) => setEditingSet(s)}
            onOpenKeys={() => navigate('keys')}
            jumpRequest={jumpRequest}
          />
        ) : view === 'sets' ? (
          <SetsPage
            state={state}
            folder={setFolderScope}
            onFolderChange={setSetFolderScope}
            hideSidebar
            edit={setEditingSet}
            onNew={(folderId) => setEditingSet({ folder_id: folderId })}
            refresh={refresh}
            notify={notify}
            open={(id) => openBooklist(id)}
            onOpenKeys={() => navigate('keys')}
          />
        ) : view === 'keys' ? (
          <KeysPage
            state={state}
            refresh={refresh}
            notify={notify}
            openSet={(id) => openBooklist(id)}
          />
        ) : view === 'approvals' ? (
          <Approvals state={state} refresh={refresh} notify={notify} />
        ) : view === 'jobs' ? (
          <Jobs state={state} refresh={refresh} notify={notify} />
        ) : (
          <Settings notify={notify} />
        )}
      </main>
      {toast && (
        <div className="toast" role="status">
          {toast}
          <button aria-label="关闭提示" onClick={() => setToast('')}>
            ×
          </button>
        </div>
      )}
      {importing && (
        <ImportDialog state={state} onClose={() => setImporting(false)} onRefresh={refresh} notify={notify} />
      )}{' '}
      {searchOpen && (
        <SearchModal
          state={state}
          defaultSetId={view === 'library' && filter.kind === 'set' ? filter.id : undefined}
          onClose={() => setSearchOpen(false)}
          onJump={(target) => {
            if (view !== 'library') {
              setFilter({ kind: 'folder', id: 'all' })
              navigate('library')
            } else if (
              filter.kind === 'set' &&
              !state.sets.find((s) => s.id === filter.id)?.documentIds.includes(target.docId)
            ) {
              setFilter({ kind: 'folder', id: 'all' })
            }
            setJumpRequest((prev) => ({ seq: (prev?.seq ?? 0) + 1, ...target }))
          }}
        />
      )}{' '}
      {editingSet && (
        <SetEditor
          state={state}
          set={editingSet.id ? editingSet : undefined}
          initialFolder={editingSet.folder_id}
          onClose={() => setEditingSet(undefined)}
          refresh={refresh}
          notify={notify}
        />
      )}{' '}
      {folderEditor && (
        <Modal title={folderEditor.id ? '编辑分类' : '创建分类'} onClose={() => setFolderEditor(undefined)}>
          <div className="modal-body">
            <label>
              分类名称
              <input autoFocus value={folderName} onChange={(e) => setFolderName(e.target.value)} />
            </label>
            {!folderEditor.id && (
              <div>
                父分类
                <FolderSelect
                  label="父分类"
                  folders={state.folders}
                  value={parent}
                  onChange={setParent}
                  roots={[{ id: '', name: '顶层分类' }]}
                />
              </div>
            )}
            {folderEditor.id && (
              <button
                onClick={() => {
                  setParent(folderEditor.id)
                  setFolderName('')
                  setFolderEditor({ parent_id: folderEditor.id })
                }}
              >
                在此分类下创建子分类
              </button>
            )}
          </div>
          <footer>
            {folderEditor.id && (
              <DeleteAction
                label="删除文献分类"
                description={
                  <p>
                    删除「{folderEditor.name}
                    」。此分类的直属文献关联和子分类提升到上一级；其他分类关联保留。删除顶层分类后，仅没有其他分类的文献才变为未分类。不会删除原文件、附件或书单关系。
                  </p>
                }
                action={() => api('/folders/' + folderEditor.id, { policy: 'promote_contents' }, 'DELETE')}
                onDone={() => {
                  setFolderEditor(undefined)
                  setFilter({ kind: 'folder', id: 'all' })
                  refresh()
                }}
                onError={notify}
              />
            )}
            <button onClick={() => setFolderEditor(undefined)}>取消</button>
            <button
              className="primary"
              disabled={!folderName.trim()}
              onClick={async () => {
                try {
                  if (folderEditor.id) await api('/folders/' + folderEditor.id, { name: folderName }, 'PATCH')
                  else await api('/folders', { name: folderName, parentId: parent || null })
                  setFolderEditor(undefined)
                  refresh()
                } catch (e) {
                  notify((e as Error).message)
                }
              }}
            >
              保存分类
            </button>
          </footer>
        </Modal>
      )}
      {editingSetFolder && (
        <SetFolderEditor
          state={state}
          folder={editingSetFolder}
          refresh={refresh}
          notify={notify}
          onClose={() => setSetFolderEditor(undefined)}
        />
      )}
    </div>
  )
}
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    void navigator.serviceWorker.register('/sw.js').catch(() => {})
  })
}

createRoot(document.getElementById('root')!).render(<App />)
