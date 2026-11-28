import { useState } from 'react'
import { api, folderPath, inFolder, type Snapshot } from './api.ts'
import { Modal } from './components.tsx'
import DeleteAction from './DeleteAction.tsx'
import { FolderSelect, sortFolderList } from './FolderSelect.tsx'

export function SetFolderEditor({
  state,
  folder,
  onClose,
  refresh,
  notify,
}: {
  state: Snapshot
  folder: any
  onClose: () => void
  refresh: () => void
  notify: (s: string) => void
}) {
  const [name, setName] = useState(folder.name ?? ''),
    [parent, setParent] = useState(folder.parent_id ?? ''),
    [busy, setBusy] = useState(false)
  return (
    <Modal title={folder.id ? '编辑书单文件夹' : '创建书单文件夹'} onClose={onClose}>
      <div className="modal-body">
        <label>
          文件夹名称
          <input autoFocus value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <div>
          上级文件夹
          <FolderSelect
            label="上级文件夹"
            folders={state.setFolders}
            value={parent}
            excludeId={folder.id || undefined}
            roots={[{ id: '', name: '根目录' }]}
            searchPlaceholder="搜索书单目录…"
            onChange={setParent}
          />
        </div>
        <p className="muted">书单文件夹独立于文献分类。移动目录会改变按目录授权的密钥可见范围。</p>
      </div>
      <footer>
        {folder.id && (
          <DeleteAction
            label="删除书单文件夹"
            description={
              <>
                <p>
                  删除「{folder.name}
                  」。直属书单和子文件夹移到上一级，顶层书单变为未分类；不会删除书单或原文件。
                </p>
                <p>
                  直接绑定此文件夹的目录授权会取消。内容移动后按目标位置重新计算授权；单独勾选的书单授权仍保留。
                </p>
              </>
            }
            action={() => api('/set-folders/' + folder.id, { policy: 'promote_contents' }, 'DELETE')}
            onDone={() => {
              refresh()
              onClose()
            }}
            onError={notify}
          />
        )}
        <button onClick={onClose}>取消</button>
        <button
          disabled={busy || !name.trim()}
          onClick={async () => {
            setBusy(true)
            try {
              await api(
                '/set-folders' + (folder.id ? '/' + folder.id : ''),
                { name, parentId: parent || null },
                folder.id ? 'PUT' : 'POST',
              )
              refresh()
              onClose()
            } catch (e) {
              notify((e as Error).message)
            } finally {
              setBusy(false)
            }
          }}
        >
          保存文件夹
        </button>
      </footer>
    </Modal>
  )
}

function setFolderAncestorChain(setFolders: Snapshot['setFolders'], id: string): string[] {
  const chain: string[] = []
  const seen = new Set<string>()
  let current = setFolders.find((f) => f.id === id)?.parent_id as string | null | undefined
  while (current && !seen.has(current)) {
    seen.add(current)
    chain.unshift(current)
    current = setFolders.find((f) => f.id === current)?.parent_id
  }
  return chain
}

function defaultSetActivePath(setFolders: Snapshot['setFolders'], sets: Snapshot['sets'], value: string[]): string[] {
  for (const id of value) {
    const s = sets.find((item) => item.id === id)
    if (s?.folder_id) return [...setFolderAncestorChain(setFolders, s.folder_id), s.folder_id]
  }
  const path: string[] = []
  let parent: string | null = null
  const seen = new Set<string>()
  while (true) {
    const children = sortFolderList(setFolders.filter((f) => f.parent_id === parent))
    if (!children.length || seen.has(children[0].id)) break
    seen.add(children[0].id)
    path.push(children[0].id)
    parent = children[0].id
  }
  return path
}

export function SetMultiSelect({
  setFolders,
  sets,
  value,
  onChange,
  onRefresh,
  notify,
  hideSelectedChips = false,
}: {
  setFolders: Snapshot['setFolders']
  sets: Snapshot['sets']
  value: string[]
  onChange: (ids: string[]) => void
  onRefresh?: () => void
  notify?: (s: string) => void
  hideSelectedChips?: boolean
}) {
  const selectedSet = new Set(value)
  const [query, setQuery] = useState(''),
    [activePath, setActivePath] = useState<string[]>(() => defaultSetActivePath(setFolders, sets, value)),
    [creatingSet, setCreatingSet] = useState<{ name: string; folderId: string } | null>(null),
    [creatingFolder, setCreatingFolder] = useState<{ name: string; parentId: string } | null>(null),
    [saving, setSaving] = useState(false)

  const q = query.trim().toLowerCase()
  const reportError = (e: unknown) => notify?.((e as Error)?.message ?? '操作失败')
  const toggleSelect = (id: string, checked: boolean) =>
    onChange(checked ? [...new Set([...value, id])] : value.filter((x) => x !== id))

  const closeAllForms = () => {
    setCreatingSet(null)
    setCreatingFolder(null)
  }

  async function submitNewSet() {
    if (!creatingSet || !creatingSet.name.trim() || saving) return
    setSaving(true)
    try {
      const created = await api('/sets', {
        name: creatingSet.name.trim(),
        documentIds: [],
        folderId: creatingSet.folderId || null,
      })
      if (creatingSet.folderId) {
        setActivePath([...setFolderAncestorChain(setFolders, creatingSet.folderId), creatingSet.folderId])
      }
      onChange([...new Set([...value, created.id])])
      setCreatingSet(null)
      onRefresh?.()
      notify?.(`已创建并勾选书单「${created.name}」`)
    } catch (e) {
      reportError(e)
    } finally {
      setSaving(false)
    }
  }

  async function submitNewFolder() {
    if (!creatingFolder || !creatingFolder.name.trim() || saving) return
    setSaving(true)
    try {
      const created = await api('/set-folders', {
        name: creatingFolder.name.trim(),
        parentId: creatingFolder.parentId || null,
      })
      setActivePath(
        creatingFolder.parentId
          ? [...setFolderAncestorChain(setFolders, creatingFolder.parentId), creatingFolder.parentId, created.id]
          : [created.id],
      )
      setCreatingFolder(null)
      onRefresh?.()
      notify?.(`已创建书单目录「${created.name}」`)
    } catch (e) {
      reportError(e)
    } finally {
      setSaving(false)
    }
  }

  // Build Finder-style columns for set folders & booklists
  const columns: {
    depth: number
    parentId: string | null
    title: string
    folders: Snapshot['setFolders']
    sets: Snapshot['sets']
  }[] = []
  const levelTitles = ['一级目录 / 书单', '二级目录 / 书单', '三级目录 / 书单']
  const rootFolders = sortFolderList(setFolders.filter((f) => f.parent_id === null))
  const rootSets = sortFolderList(sets.filter((s) => !s.folder_id))
  columns.push({
    depth: 0,
    parentId: null,
    title: setFolders.length > 0 ? levelTitles[0] : '全部书单',
    folders: rootFolders,
    sets: rootSets,
  })

  const validActivePath: string[] = []
  for (let depth = 0; depth < activePath.length; depth++) {
    const id = activePath[depth]
    const currentCol = columns[depth]
    if (!currentCol || !currentCol.folders.some((f) => f.id === id)) break
    validActivePath.push(id)
    const childFolders = sortFolderList(setFolders.filter((f) => f.parent_id === id))
    const childSets = sortFolderList(sets.filter((s) => s.folder_id === id))
    columns.push({
      depth: depth + 1,
      parentId: id,
      title: levelTitles[depth + 1] ?? `${depth + 2}级目录`,
      folders: childFolders,
      sets: childSets,
    })
  }

  const lastActiveId = validActivePath[validActivePath.length - 1] ?? ''
  const minCols = setFolders.length > 0 ? 3 : 1
  const placeholderCount = Math.max(0, minCols - columns.length)

  const searchResults = q
    ? sets
        .map((s) => ({
          set: s,
          label: s.folder_id ? `${folderPath(setFolders, s.folder_id)} / ${s.name}` : s.name,
        }))
        .filter((item) => item.label.toLowerCase().includes(q))
        .sort((a, b) => a.label.localeCompare(b.label, 'zh-CN', { numeric: true }))
    : []

  return (
    <div className="folder-multiselect">
      <div className="folder-multiselect-toolbar">
        <div className="cascader-search-box">
          <input
            aria-label="搜索书单"
            placeholder="搜索书单或目录…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          {query && (
            <button
              type="button"
              className="cascader-search-clear"
              aria-label="清空书单搜索"
              onClick={() => setQuery('')}
            >
              ×
            </button>
          )}
        </div>
        {onRefresh && (
          <div className="tree-quick-actions">
            <button
              type="button"
              className="accent-mini"
              onClick={() => {
                const next = creatingSet ? null : { name: '', folderId: lastActiveId }
                closeAllForms()
                setCreatingSet(next)
              }}
            >
              + 新书单
            </button>
            <button
              type="button"
              onClick={() => {
                const next = creatingFolder ? null : { name: '', parentId: lastActiveId }
                closeAllForms()
                setCreatingFolder(next)
              }}
            >
              + 目录
            </button>
          </div>
        )}
      </div>

      {creatingSet && (
        <div className="inline-editor-box">
          <input
            aria-label="新书单名称"
            placeholder="输入新书单名称（例如：本轮精读）…"
            value={creatingSet.name}
            disabled={saving}
            onChange={(e) => setCreatingSet({ ...creatingSet, name: e.target.value })}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault()
                void submitNewSet()
              }
              if (e.key === 'Escape') setCreatingSet(null)
            }}
          />
          <FolderSelect
            label="新书单存放目录"
            folders={setFolders}
            value={creatingSet.folderId}
            disabled={saving}
            prefix="存放于："
            roots={[{ id: '', name: '存放于：书单根目录' }]}
            searchPlaceholder="搜索书单目录…"
            onChange={(folderId) => setCreatingSet({ ...creatingSet, folderId })}
          />
          <div className="inline-editor-actions">
            <button
              type="button"
              className="primary"
              disabled={saving || !creatingSet.name.trim()}
              onClick={submitNewSet}
            >
              {saving ? '创建中…' : '创建并勾选'}
            </button>
            <button type="button" disabled={saving} onClick={() => setCreatingSet(null)}>
              取消
            </button>
          </div>
        </div>
      )}

      {creatingFolder && (
        <div className="inline-editor-box">
          <input
            aria-label="新书单目录名称"
            placeholder="输入新书单目录名称…"
            value={creatingFolder.name}
            disabled={saving}
            onChange={(e) => setCreatingFolder({ ...creatingFolder, name: e.target.value })}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault()
                void submitNewFolder()
              }
              if (e.key === 'Escape') setCreatingFolder(null)
            }}
          />
          <FolderSelect
            label="新目录上级"
            folders={setFolders}
            value={creatingFolder.parentId}
            disabled={saving}
            prefix="上级："
            roots={[{ id: '', name: '作为顶层书单目录' }]}
            searchPlaceholder="搜索书单目录…"
            onChange={(parentId) => setCreatingFolder({ ...creatingFolder, parentId })}
          />
          <div className="inline-editor-actions">
            <button
              type="button"
              className="primary"
              disabled={saving || !creatingFolder.name.trim()}
              onClick={submitNewFolder}
            >
              {saving ? '创建中…' : '创建目录'}
            </button>
            <button type="button" disabled={saving} onClick={() => setCreatingFolder(null)}>
              取消
            </button>
          </div>
        </div>
      )}

      {!hideSelectedChips && value.length > 0 && (
        <div className="document-folders">
          {value.map((id) => {
            const s = sets.find((item) => item.id === id)
            if (!s) return null
            return (
              <button
                type="button"
                key={id}
                className="category-chip"
                onClick={() => onChange(value.filter((x) => x !== id))}
              >
                {s.name} ×
              </button>
            )
          })}
          {value.length > 1 && (
            <button type="button" className="chip-clear" onClick={() => onChange([])}>
              清空 ({value.length})
            </button>
          )}
        </div>
      )}

      {q ? (
        <div className="cascader-search-list" role="group" aria-label="选择书单">
          {searchResults.length > 0 ? (
            searchResults.map(({ set: s, label }) => {
              const checked = selectedSet.has(s.id)
              return (
                <label key={s.id} className={'cascader-search-item' + (checked ? ' selected' : '')}>
                  <input
                    type="checkbox"
                    aria-label={'书单 ' + label}
                    checked={checked}
                    onChange={(e) => toggleSelect(s.id, e.target.checked)}
                  />
                  <span className="cascader-row-name" title={label}>
                    {label}
                  </span>
                  <small className="cascader-item-meta">{s.documentIds.length} 篇</small>
                </label>
              )
            })
          ) : (
            <div className="cascader-empty">没有匹配的书单</div>
          )}
        </div>
      ) : !sets.length && !setFolders.length ? (
        <div className="cascader-search-list" role="group" aria-label="选择书单">
          <div className="cascader-empty">还没有书单，可点上方「+ 新书单」直接创建并加入。</div>
        </div>
      ) : (
        <div className="folder-cascader" role="group" aria-label="选择书单">
          {columns.map((col) => {
            const totalCount = col.folders.length + col.sets.length
            return (
              <div className="cascader-col" key={col.depth}>
                <div className="cascader-col-header">
                  <span>{col.title}</span>
                  <small>{totalCount}</small>
                  {onRefresh && (
                    <button
                      type="button"
                      className="cascader-col-add"
                      title="在此目录下新建书单"
                      onClick={() => {
                        closeAllForms()
                        setCreatingSet({ name: '', folderId: col.parentId ?? '' })
                      }}
                    >
                      +
                    </button>
                  )}
                </div>
                <div className="cascader-col-list">
                  {col.folders.map((f) => {
                    const isActive = validActivePath[col.depth] === f.id
                    const totalSets = sets.filter((s) => inFolder(setFolders, s.folder_id, f.id)).length
                    const selectedInFolder = sets.filter(
                      (s) => selectedSet.has(s.id) && inFolder(setFolders, s.folder_id, f.id),
                    ).length
                    const fullPath = folderPath(setFolders, f.id)
                    return (
                      <div
                        key={f.id}
                        className={'cascader-row cascader-folder-row' + (isActive ? ' active' : '')}
                        onClick={() => setActivePath([...validActivePath.slice(0, col.depth), f.id])}
                      >
                        <span className="cascader-folder-icon" aria-hidden="true">
                          ▱
                        </span>
                        <span className="cascader-row-name" title={fullPath}>
                          {f.name}
                        </span>
                        {selectedInFolder > 0 && (
                          <small className="subtree-selected-hint" title={`目录内已选 ${selectedInFolder} 份书单`}>
                            {selectedInFolder}
                          </small>
                        )}
                        <span className="cascader-arrow" aria-hidden="true">
                          <small>{totalSets}</small> ›
                        </span>
                      </div>
                    )
                  })}
                  {col.folders.length > 0 && col.sets.length > 0 && (
                    <div className="cascader-section-divider">
                      {col.depth === 0 ? '未归入目录的书单' : '直属书单'}
                    </div>
                  )}
                  {col.sets.map((s) => {
                    const checked = selectedSet.has(s.id)
                    return (
                      <label
                        key={s.id}
                        className={'cascader-row cascader-set-row' + (checked ? ' checked' : '')}
                      >
                        <span className="cascader-check">
                          <input
                            type="checkbox"
                            aria-label={'书单 ' + s.name}
                            checked={checked}
                            onChange={(e) => toggleSelect(s.id, e.target.checked)}
                          />
                        </span>
                        <span className="cascader-row-name" title={s.name}>
                          {s.name}
                        </span>
                        <small className="cascader-item-meta">{s.documentIds.length} 篇</small>
                      </label>
                    )
                  })}
                  {totalCount === 0 && (
                    <div className="cascader-empty">
                      <span>此目录下暂无书单</span>
                      {onRefresh && (
                        <button
                          type="button"
                          className="cascader-empty-add"
                          onClick={() => {
                            closeAllForms()
                            setCreatingSet({ name: '', folderId: col.parentId ?? '' })
                          }}
                        >
                          + 在此新建书单
                        </button>
                      )}
                    </div>
                  )}
                </div>
              </div>
            )
          })}
          {Array.from({ length: placeholderCount }, (_, idx) => {
            const colDepth = columns.length + idx
            const title = levelTitles[colDepth] ?? `${colDepth + 1}级目录`
            return (
              <div className="cascader-col placeholder" key={'set-placeholder-' + colDepth}>
                <div className="cascader-col-header">
                  <span>{title}</span>
                </div>
                <div className="cascader-empty">
                  <span>点击左侧目录查看书单</span>
                </div>
              </div>
            )
          })}
        </div>
      )}
      <small className="muted">点击目录行展开下级，勾选书单即可同时加入；也可直接在上方新建书单或目录。</small>
    </div>
  )
}

export function SetGrantPicker({
  state,
  setIds,
  onSetIds,
  grants,
  onGrants,
  allBooks,
  onAllBooks,
  onRefresh,
  notify,
}: {
  state: Snapshot
  setIds: string[]
  onSetIds: (ids: string[]) => void
  grants: { folderId: string; recursive: boolean }[]
  onGrants: (g: { folderId: string; recursive: boolean }[]) => void
  allBooks: boolean
  onAllBooks: (value: boolean) => void
  onRefresh?: () => void
  notify?: (s: string) => void
}) {
  const [query, setQuery] = useState(''),
    [mode, setMode] = useState<'all' | 'selected' | 'unselected'>('all'),
    [creatingSet, setCreatingSet] = useState<{ name: string; folderId: string } | null>(null),
    [creatingFolder, setCreatingFolder] = useState<{ name: string; parentId: string } | null>(null),
    [saving, setSaving] = useState(false),
    [expanded, setExpanded] = useState<Set<string>>(() => {
      if (state.setFolders.length <= 10) return new Set(state.setFolders.map((f) => f.id))
      const active = new Set<string>()
      for (const f of state.setFolders) {
        const hasActiveGrant = grants.some((g) => inFolder(state.setFolders, g.folderId, f.id))
        const hasActiveSet = state.sets.some(
          (s) => setIds.includes(s.id) && s.folder_id && inFolder(state.setFolders, s.folder_id, f.id),
        )
        if (hasActiveGrant || hasActiveSet) active.add(f.id)
      }
      return active
    })

  const q = query.trim().toLowerCase()
  const inherited = (s: any) =>
    grants.some((g) =>
      g.recursive ? inFolder(state.setFolders, s.folder_id, g.folderId) : s.folder_id === g.folderId,
    )
  const allowed = (s: any) => setIds.includes(s.id) || inherited(s)

  const setMatchesFilter = (s: any) => {
    const modeOk = mode === 'all' || (mode === 'selected' ? allowed(s) : !allowed(s))
    if (!modeOk) return false
    if (!q) return true
    return (s.name + ' ' + folderPath(state.setFolders, s.folder_id)).toLowerCase().includes(q)
  }

  const folderHasVisibleContent = (folderId: string): boolean => {
    const f = state.setFolders.find((x) => x.id === folderId)
    if (!f) return false
    const grant = grants.find((g) => g.folderId === folderId)
    const selfModeOk = mode === 'all' || (mode === 'selected' ? !!grant : !grant)
    const selfQueryOk = !q || folderPath(state.setFolders, folderId).toLowerCase().includes(q)
    if (q && selfQueryOk && selfModeOk) return true
    if (!q && mode === 'all') return true
    if (mode === 'selected' && grant && selfQueryOk) return true
    if (state.sets.some((s) => s.folder_id === folderId && setMatchesFilter(s))) return true
    return state.setFolders.some((c) => c.parent_id === folderId && folderHasVisibleContent(c.id))
  }

  const toggleExpand = (id: string) => {
    setExpanded((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const renderSetRow = (s: any) => {
    const isInherited = inherited(s)
    const isChecked = allowed(s)
    return (
      <label key={s.id} className={'check grant-set-row' + (isChecked ? ' active' : '')}>
        <input
          type="checkbox"
          disabled={isInherited}
          checked={isChecked}
          onChange={(e) =>
            onSetIds(e.target.checked ? [...new Set([...setIds, s.id])] : setIds.filter((id) => id !== s.id))
          }
        />
        <span className="grant-set-info">
          <span className="grant-set-title">{s.name}</span>
          <small>{s.documentIds.length} 篇文献</small>
        </span>
        {isInherited && <span className="badge ready grant-inherited-badge">随目录开放</span>}
      </label>
    )
  }

  function renderFolderTree(parentId: string | null): React.ReactNode {
    return state.setFolders
      .filter((f) => f.parent_id === parentId && folderHasVisibleContent(f.id))
      .map((f) => {
        const grant = grants.find((g) => g.folderId === f.id)
        const totalInSubtree = state.sets.filter((s) => inFolder(state.setFolders, s.folder_id, f.id)).length
        const directSets = state.sets.filter((s) => s.folder_id === f.id && setMatchesFilter(s))
        const childFolders = state.setFolders.filter(
          (c) => c.parent_id === f.id && folderHasVisibleContent(c.id),
        )
        const hasChildren = directSets.length > 0 || childFolders.length > 0
        const isOpen = !!q || mode !== 'all' || expanded.has(f.id)
        return (
          <div className="grant-folder-node" key={f.id}>
            <div className={'grant-folder-bar' + (grant ? ' granted' : '')}>
              <button
                type="button"
                className="tree-chevron"
                aria-label={(isOpen ? '收起目录 ' : '展开目录 ') + f.name}
                aria-expanded={isOpen}
                onClick={() => toggleExpand(f.id)}
              >
                {hasChildren ? (isOpen ? '▾' : '▸') : '·'}
              </button>
              <button type="button" className="grant-folder-title" onClick={() => toggleExpand(f.id)}>
                <strong>{f.name}</strong>
                <small>{totalInSubtree} 份书单</small>
              </button>
              <div className="grant-folder-controls">
                <label className="check grant-whole-folder">
                  <input
                    type="checkbox"
                    aria-label={`授权整个「${f.name}」目录`}
                    checked={!!grant}
                    onChange={(e) =>
                      onGrants(
                        e.target.checked
                          ? [...grants, { folderId: f.id, recursive: true }]
                          : grants.filter((g) => g.folderId !== f.id),
                      )
                    }
                  />
                  <span>整夹动态授权</span>
                </label>
                {grant && (
                  <label className="check grant-recursive-toggle">
                    <input
                      type="checkbox"
                      checked={grant.recursive}
                      onChange={(e) =>
                        onGrants(
                          grants.map((g) => (g.folderId === f.id ? { ...g, recursive: e.target.checked } : g)),
                        )
                      }
                    />
                    <span>含子目录</span>
                  </label>
                )}
              </div>
            </div>
            {isOpen && hasChildren && (
              <div className="grant-folder-children">
                {directSets.map(renderSetRow)}
                {renderFolderTree(f.id)}
              </div>
            )}
          </div>
        )
      })
  }

  const rootSets = state.sets.filter((s) => !s.folder_id && setMatchesFilter(s))
  const allowedSets = state.sets.filter(allowed)
  const uniqueDocCount = new Set(allowedSets.flatMap((s) => s.documentIds)).size
  const matchingAllSets = state.sets.filter((s) =>
    !q ? true : (s.name + ' ' + folderPath(state.setFolders, s.folder_id)).toLowerCase().includes(q),
  )

  return (
    <fieldset className="grant-scope-root">
      <legend>授权文献范围</legend>
      <div className={'grant-all-books-card' + (allBooks ? ' active' : '')}>
        <label className="check">
          <input type="checkbox" checked={allBooks} onChange={(e) => onAllBooks(e.target.checked)} />
          全部书籍（包含今后导入）
        </label>
        <small className="muted">
          开放全库文献（含未入书单文献）与附件，不自动开启写权限。
        </small>
      </div>
      {allBooks && (
        <p className="warning grant-all-books-warning">
          当前已开放全部 {state.documents.length} 篇文献及今后导入内容；下方书单选择已暂存，取消“全部书籍”后恢复按书单授权。保存不会更换 Token。
        </p>
      )}
      <fieldset disabled={allBooks} className="grant-scoped-fieldset">
        <legend>按目录或书单精细授权</legend>
        <div className="grant-toolbar">
          <input
            aria-label="搜索授权书单"
            placeholder="搜索书单或目录名称…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <div className="segmented">
            {(
              [
                ['all', '全部', matchingAllSets.length],
                ['selected', '已授权', matchingAllSets.filter(allowed).length],
                ['unselected', '未授权', matchingAllSets.filter((s) => !allowed(s)).length],
              ] as const
            ).map(([id, label, count]) => (
              <button
                type="button"
                key={id}
                className={mode === id ? 'active' : ''}
                onClick={() => setMode(id)}
              >
                {label} ({count})
              </button>
            ))}
          </div>
        </div>
        {(state.setFolders.length > 0 || onRefresh) && !q && (
          <div className="row spread grant-tree-subbar">
            <small className="muted">勾选「整夹动态授权」后，未来移入该目录的新书单也会自动开放。</small>
            <div className="tree-quick-actions">
              {onRefresh && (
                <>
                  <button
                    type="button"
                    className="accent-mini"
                    onClick={() => {
                      setCreatingFolder(null)
                      setCreatingSet(creatingSet ? null : { name: '', folderId: '' })
                    }}
                  >
                    + 新书单
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setCreatingSet(null)
                      setCreatingFolder(creatingFolder ? null : { name: '', parentId: '' })
                    }}
                  >
                    + 目录
                  </button>
                </>
              )}
              {state.setFolders.length > 0 && (
                <>
                  <button
                    type="button"
                    onClick={() => setExpanded(new Set(state.setFolders.map((f) => f.id)))}
                  >
                    展开
                  </button>
                  <button type="button" onClick={() => setExpanded(new Set())}>
                    收起
                  </button>
                </>
              )}
            </div>
          </div>
        )}
        {creatingSet && (
          <div className="inline-editor-box" style={{ marginBottom: 8 }}>
            <input
              aria-label="授权页新建书单名称"
              placeholder="输入新书单名称…"
              value={creatingSet.name}
              disabled={saving}
              onChange={(e) => setCreatingSet({ ...creatingSet, name: e.target.value })}
            />
            <FolderSelect
              label="授权页新书单目录"
              folders={state.setFolders}
              value={creatingSet.folderId}
              disabled={saving}
              prefix="存放于："
              roots={[{ id: '', name: '存放于：书单根目录' }]}
              searchPlaceholder="搜索书单目录…"
              onChange={(folderId) => setCreatingSet({ ...creatingSet, folderId })}
            />
            <div className="inline-editor-actions">
              <button
                type="button"
                className="primary"
                disabled={saving || !creatingSet.name.trim()}
                onClick={async () => {
                  setSaving(true)
                  try {
                    const created = await api('/sets', {
                      name: creatingSet.name.trim(),
                      documentIds: [],
                      folderId: creatingSet.folderId || null,
                    })
                    if (creatingSet.folderId)
                      setExpanded((prev) => new Set([...prev, creatingSet.folderId]))
                    onSetIds([...new Set([...setIds, created.id])])
                    setCreatingSet(null)
                    onRefresh?.()
                    notify?.(`已创建并授权书单「${created.name}」`)
                  } catch (e) {
                    notify?.((e as Error).message)
                  } finally {
                    setSaving(false)
                  }
                }}
              >
                {saving ? '创建中…' : '创建并授权'}
              </button>
              <button type="button" disabled={saving} onClick={() => setCreatingSet(null)}>
                取消
              </button>
            </div>
          </div>
        )}
        {creatingFolder && (
          <div className="inline-editor-box" style={{ marginBottom: 8 }}>
            <input
              aria-label="授权页新建目录名称"
              placeholder="输入新书单目录名称…"
              value={creatingFolder.name}
              disabled={saving}
              onChange={(e) => setCreatingFolder({ ...creatingFolder, name: e.target.value })}
            />
            <FolderSelect
              label="授权页新目录上级"
              folders={state.setFolders}
              value={creatingFolder.parentId}
              disabled={saving}
              prefix="上级："
              roots={[{ id: '', name: '作为顶层书单目录' }]}
              searchPlaceholder="搜索书单目录…"
              onChange={(parentId) => setCreatingFolder({ ...creatingFolder, parentId })}
            />
            <div className="inline-editor-actions">
              <button
                type="button"
                className="primary"
                disabled={saving || !creatingFolder.name.trim()}
                onClick={async () => {
                  setSaving(true)
                  try {
                    const created = await api('/set-folders', {
                      name: creatingFolder.name.trim(),
                      parentId: creatingFolder.parentId || null,
                    })
                    setExpanded((prev) => new Set([...prev, created.id]))
                    setCreatingFolder(null)
                    onRefresh?.()
                    notify?.(`已创建书单目录「${created.name}」`)
                  } catch (e) {
                    notify?.((e as Error).message)
                  } finally {
                    setSaving(false)
                  }
                }}
              >
                {saving ? '创建中…' : '创建目录'}
              </button>
              <button type="button" disabled={saving} onClick={() => setCreatingFolder(null)}>
                取消
              </button>
            </div>
          </div>
        )}
        <div className="grant-explorer" role="group" aria-label="书单与目录授权树">
          {(grants.length > 0 || setIds.length > 0) && (
            <div className="grant-active-chips" aria-label="已选授权速览">
              <span className="grant-chips-label">已选：</span>
              {grants.map((g) => (
                <button
                  type="button"
                  key={'fg:' + g.folderId}
                  className="category-chip set-chip"
                  title="点击取消该目录动态授权"
                  onClick={() => onGrants(grants.filter((x) => x.folderId !== g.folderId))}
                >
                  目录 · {folderPath(state.setFolders, g.folderId)}
                  {g.recursive ? '（含子）' : ''} ×
                </button>
              ))}
              {setIds.map((id) => {
                const s = state.sets.find((item) => item.id === id)
                if (!s) return null
                return (
                  <button
                    type="button"
                    key={'set:' + id}
                    className="category-chip"
                    title="点击取消该书单授权"
                    onClick={() => onSetIds(setIds.filter((x) => x !== id))}
                  >
                    {s.name} ×
                  </button>
                )
              })}
            </div>
          )}
          {renderFolderTree(null)}
          {rootSets.length > 0 &&
            (state.setFolders.length > 0 ? (
              <div className="grant-unclassified-group">
                <div className="grant-unclassified-header">未归入目录的书单（{rootSets.length}）</div>
                <div className="grant-root-grid">{rootSets.map(renderSetRow)}</div>
              </div>
            ) : (
              <div className="grant-root-grid">{rootSets.map(renderSetRow)}</div>
            ))}
          {!state.sets.length && !state.setFolders.length && (
            <p className="muted grant-empty">还没有创建书单，可先勾选上方「全部书籍」或前往「书单」页创建。</p>
          )}
          {(state.sets.length > 0 || state.setFolders.length > 0) &&
            rootSets.length === 0 &&
            !state.setFolders.some((f) => f.parent_id === null && folderHasVisibleContent(f.id)) && (
              <p className="muted grant-empty">当前筛选条件下没有匹配的目录或书单。</p>
            )}
        </div>
      </fieldset>
      {!allBooks && (
        <div className="grant-summary-bar">
          <span>
            实际可见 <strong>{allowedSets.length}</strong> / {state.sets.length} 份书单（共{' '}
            <strong>{uniqueDocCount}</strong> 篇文献）
          </span>
          {(setIds.length > 0 || grants.length > 0) && (
            <button
              type="button"
              className="chip-clear"
              onClick={() => {
                onSetIds([])
                onGrants([])
              }}
            >
              清空授权选择
            </button>
          )}
        </div>
      )}
    </fieldset>
  )
}
