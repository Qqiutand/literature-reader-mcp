import { useState, type ReactNode } from 'react'
import { folderPath, inFolder } from './api.ts'

export function sortFolderList<T extends { name: string }>(items: T[]): T[] {
  return [...items].sort((a, b) => a.name.localeCompare(b.name, 'zh-CN', { numeric: true }))
}

function ancestorIds(folders: any[], id: string): string[] {
  const result: string[] = []
  const seen = new Set<string>()
  let current = folders.find((f) => f.id === id)?.parent_id as string | null | undefined
  while (current && !seen.has(current)) {
    seen.add(current)
    result.push(current)
    current = folders.find((f) => f.id === current)?.parent_id
  }
  return result
}

export function FolderIndex({
  folders,
  value,
  onChange,
  roots = [{ id: '', name: '未分类' }],
  excludeId,
  sets,
  label = '按文件夹索引',
}: {
  folders: any[]
  value: string
  onChange: (id: string) => void
  roots?: { id: string; name: string }[]
  excludeId?: string
  sets?: any[]
  label?: string
}) {
  const [open, setOpen] = useState(false),
    [query, setQuery] = useState('')
  const choose = (id: string) => {
    onChange(id)
    setOpen(false)
  }
  const matches = (name: string) => name.toLowerCase().includes(query.toLowerCase())
  function tree(parent: string | null): ReactNode {
    return (
      <>
        {sortFolderList(folders.filter((f) => f.parent_id === parent)).map((f) => (
          <details key={f.id}>
            <summary>▱ {f.name}</summary>
            {!sets && (
              <button
                type="button"
                disabled={!!excludeId && inFolder(folders, f.id, excludeId)}
                aria-pressed={value === f.id}
                onClick={() => choose(f.id)}
              >
                选择 {folderPath(folders, f.id)}
              </button>
            )}
            <div className="folder-index-children">{tree(f.id)}</div>
          </details>
        ))}
        {sets
          ?.filter((s) => s.folder_id === parent)
          .map((s) => (
            <button type="button" key={s.id} aria-pressed={value === s.id} onClick={() => choose(s.id)}>
              ≡ {s.name}
            </button>
          ))}
      </>
    )
  }
  return (
    <div className="folder-index">
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
        {label}
      </button>
      {open && (
        <div className="folder-index-panel" role="group" aria-label="文件夹索引">
          <input
            aria-label="搜索目录索引"
            placeholder={sets ? '搜索书单名称或路径' : '搜索分类名称或路径'}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          {roots.map((r) => (
            <button type="button" key={r.id} aria-pressed={value === r.id} onClick={() => choose(r.id)}>
              {r.name}
            </button>
          ))}
          {query
            ? (sets ?? folders)
                .filter((f) => matches(f.name + ' ' + folderPath(folders, sets ? f.folder_id : f.id)))
                .map((f) => (
                  <button
                    type="button"
                    key={f.id}
                    disabled={!sets && !!excludeId && inFolder(folders, f.id, excludeId)}
                    onClick={() => choose(f.id)}
                  >
                    {sets ? folderPath(folders, f.folder_id) + ' / ' + f.name : folderPath(folders, f.id)}
                  </button>
                ))
            : tree(null)}
          <button type="button" onClick={() => setOpen(false)}>
            收起索引
          </button>
        </div>
      )}
    </div>
  )
}

export function FolderSelect({
  folders,
  value,
  onChange,
  label,
  roots = [{ id: '', name: '未分类' }],
  excludeId,
  disabled = false,
  prefix = '',
  searchPlaceholder = '搜索分类名称或路径…',
}: {
  folders: any[]
  value: string
  onChange: (id: string) => void
  label: string
  roots?: { id: string; name: string }[]
  excludeId?: string
  disabled?: boolean
  prefix?: string
  searchPlaceholder?: string
}) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set(ancestorIds(folders, value)))

  const visibleFolders = excludeId
    ? folders.filter((f) => !inFolder(folders, f.id, excludeId))
    : folders
  const parentIds = visibleFolders
    .filter((f) => visibleFolders.some((c) => c.parent_id === f.id))
    .map((f) => f.id)

  const selectedRoot = roots.find((r) => r.id === value)
  const displayText = selectedRoot
    ? selectedRoot.name
    : `${prefix}${folderPath(folders, value)}`

  const toggleOpen = () => {
    if (disabled) return
    if (!open) {
      setQuery('')
      setExpanded(new Set(ancestorIds(folders, value)))
    }
    setOpen((prev) => !prev)
  }

  const choose = (id: string) => {
    onChange(id)
    setOpen(false)
    setQuery('')
  }

  const toggleExpand = (id: string) => {
    setExpanded((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  function renderTree(parentId: string | null): ReactNode {
    const siblings = sortFolderList(visibleFolders.filter((f) => f.parent_id === parentId))
    return siblings.map((f) => {
      const children = visibleFolders.filter((c) => c.parent_id === f.id)
      const hasChildren = children.length > 0
      const isOpen = expanded.has(f.id)
      const isSelected = value === f.id
      const fullPath = folderPath(folders, f.id)
      return (
        <div key={f.id}>
          <div className="folder-picker-row">
            {hasChildren ? (
              <button
                type="button"
                className="tree-chevron"
                aria-label={`${isOpen ? '收起' : '展开'} ${f.name}`}
                aria-expanded={isOpen}
                onClick={() => toggleExpand(f.id)}
              >
                {isOpen ? '▾' : '▸'}
              </button>
            ) : (
              <span className="tree-chevron-placeholder" aria-hidden="true" />
            )}
            <button
              type="button"
              className={'folder-picker-option' + (isSelected ? ' active' : '')}
              aria-pressed={isSelected}
              title={fullPath}
              onClick={() => choose(f.id)}
            >
              <span className="folder-picker-name">{f.name}</span>
              {hasChildren && !isOpen && (
                <small className="folder-picker-count">{children.length}</small>
              )}
              {isSelected && (
                <span className="folder-picker-check" aria-hidden="true">
                  ✓
                </span>
              )}
            </button>
          </div>
          {hasChildren && isOpen && (
            <div className="folder-picker-children">{renderTree(f.id)}</div>
          )}
        </div>
      )
    })
  }

  const q = query.trim().toLowerCase()
  const searchResults = q
    ? visibleFolders
        .map((f) => ({ folder: f, path: folderPath(folders, f.id) }))
        .filter((item) => item.path.toLowerCase().includes(q))
        .sort((a, b) => a.path.localeCompare(b.path, 'zh-CN', { numeric: true }))
    : []

  return (
    <div
      className="folder-select"
      onKeyDown={(e) => {
        if (e.key === 'Escape' && open) {
          e.preventDefault()
          e.stopPropagation()
          setOpen(false)
        }
      }}
    >
      <button
        type="button"
        className={'folder-picker-trigger' + (open ? ' open' : '')}
        aria-label={label}
        aria-expanded={open}
        disabled={disabled}
        title={displayText}
        onClick={toggleOpen}
      >
        <span className="folder-picker-trigger-text">{displayText}</span>
        <span className="folder-picker-caret" aria-hidden="true">
          {open ? '▴' : '▾'}
        </span>
      </button>
      {open && (
        <div className="folder-picker-panel" role="group" aria-label={label + '目录树'}>
          <div className="folder-picker-toolbar">
            <input
              aria-label={'搜索' + label}
              placeholder={searchPlaceholder}
              value={query}
              autoFocus
              onChange={(e) => setQuery(e.target.value)}
            />
            {!q && parentIds.length > 0 && (
              <div className="tree-quick-actions">
                <button type="button" onClick={() => setExpanded(new Set(parentIds))}>
                  展开
                </button>
                <button type="button" onClick={() => setExpanded(new Set())}>
                  收起
                </button>
              </div>
            )}
          </div>
          <div className="folder-picker-list">
            {!q &&
              roots.map((r) => {
                const isSelected = value === r.id
                return (
                  <button
                    type="button"
                    key={r.id}
                    className={'folder-picker-option root' + (isSelected ? ' active' : '')}
                    aria-pressed={isSelected}
                    onClick={() => choose(r.id)}
                  >
                    <span className="folder-picker-name">{r.name}</span>
                    {isSelected && (
                      <span className="folder-picker-check" aria-hidden="true">
                        ✓
                      </span>
                    )}
                  </button>
                )
              })}
            {q ? (
              searchResults.length > 0 ? (
                searchResults.map(({ folder, path }) => {
                  const isSelected = value === folder.id
                  return (
                    <button
                      type="button"
                      key={folder.id}
                      className={'folder-picker-option' + (isSelected ? ' active' : '')}
                      aria-pressed={isSelected}
                      title={path}
                      onClick={() => choose(folder.id)}
                    >
                      <span className="folder-picker-name">{path}</span>
                      {isSelected && (
                        <span className="folder-picker-check" aria-hidden="true">
                          ✓
                        </span>
                      )}
                    </button>
                  )
                })
              ) : (
                <div className="folder-picker-empty">没有匹配的目录</div>
              )
            ) : (
              renderTree(null)
            )}
          </div>
        </div>
      )}
    </div>
  )
}
