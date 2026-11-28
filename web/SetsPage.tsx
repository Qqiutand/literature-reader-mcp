import { useEffect, useState, type ReactNode } from 'react'
import { folderPath, inFolder, type Snapshot } from './api.ts'
import { SlipcaseStack } from './BookCover.tsx'
import { SetFolderEditor } from './SetFolders.tsx'

const SETS_VIEW_KEY = 'literature-reader:sets-view:v1'

function readSetsView(): 'slipcase' | 'catalog' {
  try {
    return localStorage.getItem(SETS_VIEW_KEY) === 'catalog' ? 'catalog' : 'slipcase'
  } catch {
    return 'slipcase'
  }
}

export function SetsPage({
  state,
  edit,
  open,
  onNew,
  refresh,
  notify,
  folder: controlledFolder,
  onFolderChange,
  hideSidebar = false,
  onOpenKeys,
}: {
  state: Snapshot
  edit: (set: any) => void
  open: (id: string) => void
  onNew: (folderId?: string | null) => void
  refresh: () => void
  notify: (message: string) => void
  folder?: string
  onFolderChange?: (id: string) => void
  hideSidebar?: boolean
  onOpenKeys?: () => void
}) {
  const [internalFolder, setInternalFolder] = useState('all')
  const folder = controlledFolder ?? internalFolder
  const setFolder = (next: string) => {
    if (onFolderChange) onFolderChange(next)
    else setInternalFolder(next)
  }
  const [query, setQuery] = useState('')
  const [layout, setLayout] = useState<'slipcase' | 'catalog'>(readSetsView)
  const [collapsed, setCollapsed] = useState(new Set<string>())
  const [editingFolder, setEditingFolder] = useState<any>()

  useEffect(() => {
    if (!['all', 'none'].includes(folder) && !state.setFolders.some((f) => f.id === folder)) setFolder('all')
  }, [folder, state.setFolders])

  function switchLayout(next: 'slipcase' | 'catalog') {
    setLayout(next)
    try {
      localStorage.setItem(SETS_VIEW_KEY, next)
    } catch {
      // Ignore storage failures.
    }
  }

  const destination = ['all', 'none'].includes(folder) ? null : folder
  const title =
    folder === 'all' ? '全部书单' : folder === 'none' ? '未分类' : folderPath(state.setFolders, folder)
  const scoped = state.sets.filter((s) => inFolder(state.setFolders, s.folder_id, folder))
  const visible = scoped
    .filter((s) => s.name.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()))
    .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN', { numeric: true }))
  const documentNames = new Map(state.documents.map((d) => [d.id, d.title]))
  const documentHashes = new Map(state.documents.map((d) => [d.id, d.hash as string]))

  function choose(id: string) {
    setFolder(id)
    setQuery('')
  }

  function tree(parent: string | null, depth = 0): ReactNode {
    return state.setFolders
      .filter((f) => f.parent_id === parent)
      .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN', { numeric: true }))
      .map((f) => {
        const children = state.setFolders.some((child) => child.parent_id === f.id)
        const expanded = !collapsed.has(f.id)
        return (
          <div key={f.id}>
            <div
              className={'sets-directory-row' + (folder === f.id ? ' active' : '')}
              style={{ paddingLeft: 5 + depth * 15 }}
            >
              {children ? (
                <button
                  type="button"
                  className="sets-directory-toggle"
                  aria-label={`${expanded ? '收起' : '展开'}书单目录 ${f.name}`}
                  aria-expanded={expanded}
                  onClick={() =>
                    setCollapsed((previous) => {
                      const next = new Set(previous)
                      if (next.has(f.id)) next.delete(f.id)
                      else next.add(f.id)
                      return next
                    })
                  }
                >
                  {expanded ? '▾' : '▸'}
                </button>
              ) : (
                <span className="sets-directory-space" />
              )}
              <button
                type="button"
                className="sets-directory-select"
                title={folderPath(state.setFolders, f.id)}
                aria-label={`查看目录 ${folderPath(state.setFolders, f.id)}`}
                aria-pressed={folder === f.id}
                onClick={() => choose(f.id)}
              >
                <svg aria-hidden="true" width="15" height="15" viewBox="0 0 20 20" fill="none">
                  <path
                    d="M2.5 5.5h5l1.5 2h8.5v9h-15zM2.5 8h15"
                    stroke="currentColor"
                    strokeWidth="1.3"
                    strokeLinejoin="round"
                  />
                </svg>
                <span>{f.name}</span>
                <small>
                  {state.sets.filter((s) => inFolder(state.setFolders, s.folder_id, f.id)).length}
                </small>
              </button>
              <button
                type="button"
                className="sets-directory-edit"
                aria-label={`编辑目录 ${folderPath(state.setFolders, f.id)}`}
                title="重命名、移动或删除目录"
                onClick={() => setEditingFolder(f)}
              >
                ···
              </button>
            </div>
            {children && expanded && tree(f.id, depth + 1)}
          </div>
        )
      })
  }

  return (
    <section className={'sets-workspace' + (hideSidebar ? ' single-pane' : '')} aria-label="书单管理">
      {!hideSidebar && (
        <nav className="sets-directories" aria-label="书单文件夹">
          <div className="sets-directory-heading">
            <span>文件夹</span>
            <button
              type="button"
              aria-label="新建书单文件夹"
              title={destination ? `在「${title}」下新建子文件夹` : '新建顶层文件夹'}
              onClick={() => setEditingFolder({ parent_id: destination })}
            >
              ＋
            </button>
          </div>
          <div className="sets-directory-scroll">
            {[
              ['all', '全部书单', state.sets.length],
              ['none', '未分类', state.sets.filter((s) => !s.folder_id).length],
            ].map(([id, name, count]) => (
              <button
                type="button"
                key={id}
                className={'sets-directory-root' + (folder === id ? ' active' : '')}
                aria-pressed={folder === id}
                onClick={() => choose(String(id))}
              >
                <span>{name}</span>
                <small>{count}</small>
              </button>
            ))}
            <div className="sets-directory-tree">{tree(null)}</div>
            {!state.setFolders.length && <p className="sets-directory-empty">用上方 ＋ 创建文件夹。</p>}
          </div>
        </nav>
      )}
      <div className="sets-content">
        <div className="sets-toolbar">
          <div className="sets-search-inline">
            <input
              aria-label="搜索书单"
              placeholder="搜索当前目录中的书单…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            {query && (
              <button type="button" onClick={() => setQuery('')}>
                清除
              </button>
            )}
          </div>
          <span className="sets-count-meta">
            {visible.length} SETS{destination ? ' · 含子目录' : ''}
          </span>
          <div className="segmented" role="group" aria-label="书单视图切换">
            <button
              type="button"
              className={layout === 'slipcase' ? 'active' : ''}
              onClick={() => switchLayout('slipcase')}
            >
              书匣
            </button>
            <button
              type="button"
              className={layout === 'catalog' ? 'active' : ''}
              onClick={() => switchLayout('catalog')}
            >
              目录
            </button>
          </div>
          {!hideSidebar && (
            <button type="button" className="primary" onClick={() => onNew(destination)}>
              ＋ 新建书单
            </button>
          )}
        </div>

        <div className="sets-list-scroll">
          {visible.length > 0 ? (
            layout === 'slipcase' ? (
              <div className="sets-swiss-grid">
                {visible.map((s) => {
                  const samples = s.documentIds
                    .slice(0, 3)
                    .map((id: string) => documentNames.get(id))
                    .filter(Boolean)
                  const keys = state.keys.filter((k) => k.effectiveSetIds.includes(s.id))
                  const folderLabel = s.folder_id ? folderPath(state.setFolders, s.folder_id) : '未分类'
                  const keyLabel =
                    keys.length === 1
                      ? `${keys[0].name}（密钥）`
                      : keys.length > 1
                        ? `${keys[0].name} 等 ${keys.length} 枚密钥`
                        : ''
                  return (
                    <article key={s.id} className="set-swiss-entry">
                      <button
                        type="button"
                        className="set-stack-btn"
                        aria-label={`打开书单 ${s.name}`}
                        onClick={() => open(s.id)}
                      >
                        <SlipcaseStack
                          docIds={s.documentIds}
                          docHashes={documentHashes}
                          fallbackSeed={s.id || s.name}
                        />
                      </button>
                      <div className="set-entry-body">
                        <button
                          type="button"
                          className="set-entry-title"
                          onClick={() => open(s.id)}
                          title={s.name}
                        >
                          {s.name}
                        </button>
                        <p className="set-entry-samples" title={samples.join(' · ') || '空书单'}>
                          {samples.length > 0
                            ? samples.join(' · ')
                            : '空书单 · 点右侧「编辑」从文献库挑选书籍'}
                        </p>
                        <div className="set-entry-meta">
                          <span className="swiss-tag">{folderLabel}</span>
                          {keyLabel ? (
                            onOpenKeys ? (
                              <button
                                type="button"
                                className="swiss-link-accent"
                                title={keys.map((k) => k.name).join('、')}
                                onClick={onOpenKeys}
                              >
                                {keyLabel}
                              </button>
                            ) : (
                              <span className="swiss-link-accent">{keyLabel}</span>
                            )
                          ) : (
                            <span className="muted">未绑定密钥</span>
                          )}
                          <button
                            type="button"
                            className="swiss-link set-entry-edit"
                            aria-label={`编辑书单 ${s.name}`}
                            onClick={() => edit(s)}
                          >
                            编辑
                          </button>
                        </div>
                      </div>
                    </article>
                  )
                })}
              </div>
            ) : (
              <div className="sets-catalog-list">
                {visible.map((s) => {
                  const samples = s.documentIds
                    .slice(0, 3)
                    .map((id: string) => documentNames.get(id))
                    .filter(Boolean)
                  const keys = state.keys.filter((k) => k.effectiveSetIds.includes(s.id))
                  const folderLabel = s.folder_id ? folderPath(state.setFolders, s.folder_id) : '未分类'
                  return (
                    <article key={s.id} className="set-catalog-row">
                      <span className="set-catalog-num">
                        {String(s.documentIds.length).padStart(2, '0')} 部
                      </span>
                      <div className="set-catalog-main">
                        <div className="set-catalog-head">
                          <button type="button" className="set-entry-title" onClick={() => open(s.id)}>
                            {s.name}
                          </button>
                          <span className="swiss-tag">{folderLabel}</span>
                        </div>
                        <p className="set-entry-samples">
                          {samples.length > 0 ? `收录：${samples.join(' / ')}` : '空书单'}
                        </p>
                      </div>
                      <div className="set-catalog-right">
                        <span className="muted">
                          {keys.length > 0 ? `${keys.length} 枚密钥` : '未授权'}
                        </span>
                        <button
                          type="button"
                          className="swiss-link"
                          aria-label={`编辑书单 ${s.name}`}
                          onClick={() => edit(s)}
                        >
                          编辑
                        </button>
                      </div>
                    </article>
                  )
                })}
              </div>
            )
          ) : (
            <div className="sets-empty">
              <p>{query ? '没有找到匹配的书单' : '这个目录还没有书单'}</p>
              <small>
                {query ? '试试其他关键词，或切换左侧目录。' : '点击右上角「新建书单」，从文献库中选择论文。'}
              </small>
            </div>
          )}
        </div>
        <p className="sets-page-note">
          点击书单名称或叠书封开始阅读，点「编辑」调整名称和文献；AI 访问范围可在「密钥」标签管理。
        </p>
      </div>
      {editingFolder && (
        <SetFolderEditor
          state={state}
          folder={editingFolder}
          refresh={refresh}
          notify={notify}
          onClose={() => setEditingFolder(undefined)}
        />
      )}
    </section>
  )
}
