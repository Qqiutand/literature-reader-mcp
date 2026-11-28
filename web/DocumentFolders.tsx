import { useState, type ReactNode } from 'react'
import { api, documentFolderIds, folderPath, inFolder, type Snapshot } from './api.ts'
import { Modal } from './components.tsx'
import { FolderSelect, sortFolderList } from './FolderSelect.tsx'

export function DocumentFolderBadges({ folders, doc }: { folders: any[]; doc: any }) {
  const ids = documentFolderIds(doc)
  return (
    <span className="document-folders">
      {ids.length ? (
        ids.map((id) => (
          <span key={id} className="badge category" title={folderPath(folders, id)}>
            {folderPath(folders, id)}
          </span>
        ))
      ) : (
        <span className="muted">未分类</span>
      )}
    </span>
  )
}

function hasSelectedDescendant(folders: any[], parentId: string, selected: Set<string>): boolean {
  for (const f of folders) {
    if (f.parent_id !== parentId) continue
    if (selected.has(f.id) || hasSelectedDescendant(folders, f.id, selected)) return true
  }
  return false
}

function countSubtreeSelected(folders: any[], parentId: string, selected: Set<string>): number {
  let count = 0
  for (const f of folders) {
    if (f.parent_id !== parentId) continue
    if (selected.has(f.id)) count += 1
    count += countSubtreeSelected(folders, f.id, selected)
  }
  return count
}

function ancestorChain(folders: any[], id: string): string[] {
  const chain: string[] = []
  const seen = new Set<string>()
  let current = folders.find((f) => f.id === id)?.parent_id as string | null | undefined
  while (current && !seen.has(current)) {
    seen.add(current)
    chain.unshift(current)
    current = folders.find((f) => f.id === current)?.parent_id
  }
  return chain
}

export function FolderMultiSelect({
  folders,
  value,
  onChange,
  onRefresh,
  notify,
  hideSelectedChips = false,
}: {
  folders: any[]
  value: string[]
  onChange: (ids: string[]) => void
  onRefresh?: () => void
  notify?: (s: string) => void
  hideSelectedChips?: boolean
}) {
  const selectedSet = new Set(value)
  const [query, setQuery] = useState(''),
    [activePath, setActivePath] = useState<string[]>(() => {
      for (const id of value) {
        const f = folders.find((item) => item.id === id)
        if (!f) continue
        const ancestors = ancestorChain(folders, id)
        const hasChildren = folders.some((c) => c.parent_id === id)
        return hasChildren ? [...ancestors, id] : ancestors
      }
      return []
    }),
    [creating, setCreating] = useState<{ name: string; parentId: string } | null>(null),
    [saving, setSaving] = useState(false)

  const reportError = (e: unknown) => {
    const msg = (e as Error)?.message ?? '操作失败'
    if (notify) notify(msg)
  }

  const toggleSelect = (id: string, checked: boolean) => {
    onChange(checked ? [...new Set([...value, id])] : value.filter((x) => x !== id))
  }

  async function submitCreate() {
    if (!creating || !creating.name.trim() || saving) return
    setSaving(true)
    try {
      const created = await api('/folders', {
        name: creating.name.trim(),
        parentId: creating.parentId || null,
      })
      if (creating.parentId) {
        setActivePath([...ancestorChain(folders, creating.parentId), creating.parentId])
      }
      onChange([...new Set([...value, created.id])])
      setCreating(null)
      onRefresh?.()
      notify?.(`已创建并勾选分类「${created.name}」`)
    } catch (e) {
      reportError(e)
    } finally {
      setSaving(false)
    }
  }

  // Build Finder-style columns from root along activePath
  const columns: { depth: number; parentId: string | null; title: string; items: any[] }[] = []
  const levelTitles = ['一级大类', '二级方向', '三级细类']
  const rootItems = sortFolderList(folders.filter((f) => f.parent_id === null))
  columns.push({ depth: 0, parentId: null, title: levelTitles[0], items: rootItems })

  const validActivePath: string[] = []
  for (let depth = 0; depth < activePath.length; depth++) {
    const id = activePath[depth]
    const currentCol = columns[depth]
    if (!currentCol || !currentCol.items.some((f) => f.id === id)) break
    validActivePath.push(id)
    const children = sortFolderList(folders.filter((f) => f.parent_id === id))
    if (children.length > 0) {
      columns.push({
        depth: depth + 1,
        parentId: id,
        title: levelTitles[depth + 1] ?? `${depth + 2}级分类`,
        items: children,
      })
    }
  }

  const q = query.trim().toLowerCase()
  const searchResults = q
    ? folders
        .map((f) => ({ folder: f, path: folderPath(folders, f.id) }))
        .filter((item) => item.path.toLowerCase().includes(q))
        .sort((a, b) => a.path.localeCompare(b.path, 'zh-CN', { numeric: true }))
    : []

  const minCols = 3
  const placeholderCount = Math.max(0, minCols - columns.length)
  const lastActiveId = validActivePath[validActivePath.length - 1]
  const lastActiveFolder = lastActiveId ? folders.find((f) => f.id === lastActiveId) : undefined

  return (
    <div className="folder-multiselect">
      <div className="folder-multiselect-toolbar">
        <div className="cascader-search-box">
          <input
            aria-label="搜索分类目录"
            placeholder="搜索分类名称或路径…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          {query && (
            <button
              type="button"
              className="cascader-search-clear"
              aria-label="清空分类搜索"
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
                setCreating(creating ? null : { name: '', parentId: lastActiveId ?? '' })
              }}
            >
              + 新分类
            </button>
          </div>
        )}
      </div>
      {creating && (
        <div className="inline-editor-box">
          <input
            aria-label="新分类名称"
            placeholder="输入新分类名称…"
            value={creating.name}
            disabled={saving}
            onChange={(e) => setCreating({ ...creating, name: e.target.value })}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault()
                void submitCreate()
              }
              if (e.key === 'Escape') setCreating(null)
            }}
          />
          <FolderSelect
            label="上级分类"
            folders={folders}
            value={creating.parentId}
            disabled={saving}
            prefix="上级："
            roots={[{ id: '', name: '作为顶层分类' }]}
            onChange={(parentId) => setCreating({ ...creating, parentId })}
          />
          <div className="inline-editor-actions">
            <button
              type="button"
              className="primary"
              disabled={saving || !creating.name.trim()}
              onClick={submitCreate}
            >
              {saving ? '创建中…' : '创建并勾选'}
            </button>
            <button type="button" disabled={saving} onClick={() => setCreating(null)}>
              取消
            </button>
          </div>
        </div>
      )}
      {!hideSelectedChips && value.length > 0 && (
        <div className="document-folders">
          {value.map((id) => (
            <button
              type="button"
              key={id}
              className="category-chip"
              aria-label={'取消分类 ' + folderPath(folders, id)}
              onClick={() => onChange(value.filter((f) => f !== id))}
            >
              {folderPath(folders, id)} ×
            </button>
          ))}
          {value.length > 1 && (
            <button type="button" className="chip-clear" onClick={() => onChange([])}>
              清空 ({value.length})
            </button>
          )}
        </div>
      )}
      {q ? (
        <div className="cascader-search-list" role="group" aria-label="多选分类目录">
          {searchResults.length > 0 ? (
            searchResults.map(({ folder, path }) => {
              const checked = selectedSet.has(folder.id)
              return (
                <label key={folder.id} className={'cascader-search-item' + (checked ? ' selected' : '')}>
                  <input
                    type="checkbox"
                    aria-label={'分类 ' + path}
                    checked={checked}
                    onChange={(e) => toggleSelect(folder.id, e.target.checked)}
                  />
                  <span>{path}</span>
                </label>
              )
            })
          ) : (
            <div className="cascader-empty">没有匹配的分类</div>
          )}
        </div>
      ) : !folders.length ? (
        <div className="cascader-search-list" role="group" aria-label="多选分类目录">
          <div className="cascader-empty">尚未创建分类，可点上方「+ 新分类」直接创建。</div>
        </div>
      ) : (
        <div className="folder-cascader" role="group" aria-label="多选分类目录">
          {columns.map((col) => (
            <div className="cascader-col" key={col.depth}>
              <div className="cascader-col-header">
                <span>{col.title}</span>
                <small>{col.items.length}</small>
                {onRefresh && (
                  <button
                    type="button"
                    className="cascader-col-add"
                    title={`在${col.title}下新建分类`}
                    onClick={() => setCreating({ name: '', parentId: col.parentId ?? '' })}
                  >
                    +
                  </button>
                )}
              </div>
              <div className="cascader-col-list">
                {col.items.map((f) => {
                  const childCount = folders.filter((c) => c.parent_id === f.id).length
                  const hasChildren = childCount > 0
                  const isActive = validActivePath[col.depth] === f.id
                  const isChecked = selectedSet.has(f.id)
                  const childSelected = hasChildren ? countSubtreeSelected(folders, f.id, selectedSet) : 0
                  const fullPath = folderPath(folders, f.id)
                  return (
                    <div
                      key={f.id}
                      className={
                        'cascader-row' +
                        (isActive ? ' active' : '') +
                        (isChecked ? ' checked' : '')
                      }
                      onClick={() => setActivePath([...validActivePath.slice(0, col.depth), f.id])}
                    >
                      <label className="cascader-check" onClick={(e) => e.stopPropagation()}>
                        <input
                          type="checkbox"
                          aria-label={'分类 ' + fullPath}
                          checked={isChecked}
                          onChange={(e) => {
                            toggleSelect(f.id, e.target.checked)
                            setActivePath([...validActivePath.slice(0, col.depth), f.id])
                          }}
                        />
                      </label>
                      <span className="cascader-row-name" title={fullPath}>
                        {f.name}
                      </span>
                      {childSelected > 0 && (
                        <small className="subtree-selected-hint" title={`下级已选 ${childSelected} 项`}>
                          {childSelected}
                        </small>
                      )}
                      {hasChildren && (
                        <span className="cascader-arrow" aria-hidden="true">
                          <small>{childCount}</small> ›
                        </span>
                      )}
                    </div>
                  )
                })}
              </div>
            </div>
          ))}
          {Array.from({ length: placeholderCount }, (_, idx) => {
            const colDepth = columns.length + idx
            const title = levelTitles[colDepth] ?? `${colDepth + 1}级分类`
            const isImmediateNext = idx === 0 && lastActiveFolder && columns.length - 1 === validActivePath.length - 1
            return (
              <div className="cascader-col placeholder" key={'placeholder-' + colDepth}>
                <div className="cascader-col-header">
                  <span>{title}</span>
                </div>
                <div className="cascader-empty">
                  {isImmediateNext ? (
                    <>
                      <span>「{lastActiveFolder.name}」下无子分类</span>
                      {onRefresh && (
                        <button
                          type="button"
                          className="cascader-empty-add"
                          onClick={() => setCreating({ name: '', parentId: lastActiveFolder.id })}
                        >
                          + 在此新建子分类
                        </button>
                      )}
                    </>
                  ) : idx === 0 ? (
                    <span>点击左侧分类展开下级</span>
                  ) : (
                    <span>逐级选择分类</span>
                  )}
                </div>
              </div>
            )
          })}
        </div>
      )}
      <small className="muted">点击整行展开下一级，勾选复选框选中该分类；浏览父分类时会自动汇总子分类文献。</small>
    </div>
  )
}

export function DocumentFoldersDialog({
  state,
  documents,
  onClose,
  onDone,
  notify,
}: {
  state: Snapshot
  documents: any[]
  onClose: () => void
  onDone: () => void
  notify: (s: string) => void
}) {
  // Snapshot the preview and versions; polling must not silently approve new changes.
  const [original] = useState(documents),
    [mode, setMode] = useState<'add' | 'remove' | 'replace'>('add'),
    [selected, setSelected] = useState<string[]>([]),
    [busy, setBusy] = useState(false)
  const names = (ids: string[]) =>
    ids.length ? ids.map((id) => folderPath(state.folders, id)).join('；') : '未分类'
  const result = (doc: any) =>
    mode === 'add'
      ? [...new Set([...documentFolderIds(doc), ...selected])]
      : mode === 'remove'
        ? documentFolderIds(doc).filter((id) => !selected.includes(id))
        : selected
  return (
    <Modal
      title="管理文献分类"
      wide
      onClose={() => {
        if (!busy) onClose()
      }}
    >
      <div className="modal-body">
        <fieldset disabled={busy}>
          <legend>为 {original.length} 篇文献管理分类</legend>
          <label>
            操作方式
            <select
              aria-label="分类操作方式"
              value={mode}
              onChange={(e) => setMode(e.target.value as typeof mode)}
            >
              <option value="add">添加分类（保留原分类）</option>
              <option value="remove">移出所选分类（保留其他分类）</option>
              <option value="replace">替换全部分类</option>
            </select>
          </label>
          <p className={mode === 'replace' ? 'danger-text' : 'muted'}>
            {mode === 'add'
              ? '同一文献可以同时属于不同分支，不会复制文件，也不改动分类目录结构。'
              : mode === 'remove'
                ? '只移除明确勾选的分类关联，不删除文献。父分类的子分类关联不会被一并移除。'
                : '将移除未勾选的原分类；不勾选任何分类会变为未分类。请检查下面的逐篇预览。'}
          </p>
          <FolderMultiSelect
            folders={state.folders}
            value={selected}
            onChange={setSelected}
            onRefresh={onDone}
            notify={notify}
          />
        </fieldset>
        <h3>变更预览</h3>
        <div className="membership-preview">
          {original.map((doc) => (
            <div key={doc.id}>
              <strong>{doc.title}</strong>
              <p>当前：{names(documentFolderIds(doc))}</p>
              <p>操作后：{names(result(doc))}</p>
            </div>
          ))}
        </div>
        <p className="muted">书单成员、密钥授权、原文、概要和附件不变。</p>
      </div>
      <footer>
        <button disabled={busy} onClick={onClose}>
          取消
        </button>
        <button
          className={mode === 'replace' ? 'danger' : 'primary'}
          disabled={busy || !original.length || (mode !== 'replace' && !selected.length)}
          onClick={async () => {
            setBusy(true)
            try {
              await api('/documents/folders', {
                documentIds: original.map((d) => d.id),
                folderIds: selected,
                mode,
                expectedVersions: Object.fromEntries(original.map((d) => [d.id, d.version])),
              })
              onDone()
              onClose()
              notify('已更新分类关联；书单和授权未改变')
            } catch (e) {
              notify((e as Error).message)
            } finally {
              setBusy(false)
            }
          }}
        >
          {busy
            ? '正在保存…'
            : mode === 'add'
              ? '确认添加分类'
              : mode === 'remove'
                ? '确认移出分类'
                : '确认替换全部分类'}
        </button>
      </footer>
    </Modal>
  )
}
