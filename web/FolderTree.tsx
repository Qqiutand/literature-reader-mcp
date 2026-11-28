import type { ReactNode } from 'react'
import { inDocumentFolder, type Snapshot } from './api.ts'

export const collapsedFoldersStorageKey = 'literature-reader:collapsed-document-folders:v1'

export function readCollapsedFolders(): Set<string> {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(collapsedFoldersStorageKey) ?? '[]')
    return new Set(Array.isArray(saved) ? saved.filter((id): id is string => typeof id === 'string') : [])
  } catch {
    // Blocked storage or an old/corrupt preference must not prevent browsing.
    return new Set()
  }
}

export function FolderTree({
  folders,
  documents,
  selectedId,
  collapsed,
  onToggle,
  onSelect,
  onEdit,
  onCreateChild,
}: {
  folders: Snapshot['folders']
  documents: Snapshot['documents']
  selectedId?: string
  collapsed: ReadonlySet<string>
  onToggle: (id: string) => void
  onSelect: (id: string) => void
  onEdit: (folder: Snapshot['folders'][number]) => void
  onCreateChild: (id: string) => void
}) {
  function tree(parentId: string | null, depth = 0): ReactNode {
    return folders
      .filter((f) => f.parent_id === parentId)
      .map((f) => {
        const hasChildren = folders.some((child) => child.parent_id === f.id),
          expanded = !collapsed.has(f.id)
        return (
          <div key={f.id}>
            <div
              className={'nav-folder ' + (selectedId === f.id ? 'active' : '')}
              style={{ paddingLeft: 2 + depth * 16 }}
            >
              {hasChildren ? (
                <button
                  type="button"
                  className="folder-toggle"
                  aria-label={`${expanded ? '收起' : '展开'}分类 ${f.name}`}
                  aria-expanded={expanded}
                  aria-controls={`folder-children-${f.id}`}
                  title={expanded ? '收起子分类' : '展开子分类'}
                  onClick={() => onToggle(f.id)}
                >
                  <span aria-hidden="true">{expanded ? '▾' : '▸'}</span>
                </button>
              ) : (
                <span className="folder-toggle-placeholder" aria-hidden="true" />
              )}
              <button
                type="button"
                className="folder-nav-select"
                title={f.name}
                onClick={() => onSelect(f.id)}
              >
                <span className="folder-icon" aria-hidden="true">
                  <svg width="16" height="16" viewBox="0 0 20 20" fill="none">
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
                <small className="folder-count">
                  {documents.filter((d) => inDocumentFolder(folders, d, f.id)).length}
                </small>
              </button>
              <div className="folder-row-actions">
                <button
                  type="button"
                  className="folder-menu"
                  aria-label={`编辑分类 ${f.name}`}
                  onClick={() => onEdit(f)}
                >
                  ···
                </button>
                <button
                  type="button"
                  className="folder-menu"
                  aria-label={`创建子分类 ${f.name}`}
                  onClick={() => onCreateChild(f.id)}
                >
                  ＋
                </button>
              </div>
            </div>
            {hasChildren && expanded && <div id={`folder-children-${f.id}`}>{tree(f.id, depth + 1)}</div>}
          </div>
        )
      })
  }
  return <>{tree(null)}</>
}
