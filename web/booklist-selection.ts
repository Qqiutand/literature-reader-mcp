import { documentFolderIds, inDocumentFolder, type Snapshot } from './api.ts'

export type SourceScope = 'all' | 'zotero' | 'other'
export type BooklistScope =
  | { kind: 'source'; source: SourceScope }
  | { kind: 'folder'; source: Exclude<SourceScope, 'all'>; id: string }
  | { kind: 'selected' }

export function fromSource(document: any, source: SourceScope) {
  return source === 'all' || (document.zotero?.source === 'zotero') === (source === 'zotero')
}

// Source identity comes from import provenance, never from a folder's display name.
export function sourceFolders(folders: Snapshot['folders'], source: Exclude<SourceScope, 'all'>) {
  const owned = new Set(folders.filter((f) => f.created_by === 'zotero-sync').map((f) => f.id))
  const roots = new Set(folders.filter((f) => owned.has(f.id) && !owned.has(f.parent_id)).map((f) => f.id))
  if (source === 'zotero') {
    return folders
      .filter((f) => owned.has(f.id) && !roots.has(f.id))
      .map((f) => ({
        ...f,
        parent_id: roots.has(f.parent_id) ? null : f.parent_id,
      }))
  }
  return folders
    .filter((f) => !owned.has(f.id))
    .map((f) => ({
      ...f,
      parent_id: owned.has(f.parent_id) ? null : f.parent_id,
    }))
}

export function filterBooklistDocuments(
  state: Pick<Snapshot, 'documents' | 'folders'>,
  scope: BooklistScope,
  selected: readonly string[],
  query = '',
) {
  const chosen = new Set(selected)
  const words = query.toLocaleLowerCase().trim().split(/\s+/).filter(Boolean)
  const classifiedFolders =
    scope.kind === 'folder' && scope.id === 'none'
      ? new Set(sourceFolders(state.folders, scope.source).map((f) => f.id))
      : null
  return state.documents.filter((d) => {
    if (scope.kind === 'selected') {
      if (!chosen.has(d.id)) return false
    } else {
      if (!fromSource(d, scope.source)) return false
      if (scope.kind === 'folder') {
        // "none" is unfiled within the source, including items directly in its sync root.
        const matches =
          scope.id === 'none'
            ? !documentFolderIds(d).some((id) => classifiedFolders!.has(id))
            : inDocumentFolder(state.folders, d, scope.id)
        if (!matches) return false
      }
    }
    const text = [d.title, d.authors, ...(d.zotero?.items ?? []).flatMap((i: any) => [i.doi, i.date])]
      .filter(Boolean)
      .join(' ')
      .toLocaleLowerCase()
    return words.every((word) => text.includes(word))
  })
}

// A bulk operation affects every matching result, including unrendered pages, and
// retains selections from other folders. Multi-folder membership never duplicates a paper.
export function selectMatching(selected: readonly string[], matches: readonly string[], checked: boolean) {
  const ids = new Set(matches)
  return checked ? [...new Set([...selected, ...matches])] : selected.filter((id) => !ids.has(id))
}
