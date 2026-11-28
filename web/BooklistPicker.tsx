import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { folderPath, stateLabels, type Snapshot } from './api.ts'
import {
  filterBooklistDocuments,
  fromSource,
  selectMatching,
  sourceFolders,
  type BooklistScope,
} from './booklist-selection.ts'

export function BooklistPicker({
  state,
  selected,
  onChange,
  editing = false,
}: {
  state: Snapshot
  selected: string[]
  onChange: (ids: string[]) => void
  editing?: boolean
}) {
  const [scope, setScope] = useState<BooklistScope>(() =>
    editing
      ? { kind: 'selected' }
      : {
          kind: 'source',
          source: state.documents.some((d) => fromSource(d, 'zotero')) ? 'zotero' : 'all',
        },
  )
  const [query, setQuery] = useState('')
  const [expanded, setExpanded] = useState(new Set(['source:zotero', 'source:other']))
  const [limit, setLimit] = useState(80)
  const allCheck = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const matches = useMemo(
    () => filterBooklistDocuments(state, scope, selected, query),
    [state, scope, selected, query],
  )
  const chosen = new Set(selected)
  const checkedCount = matches.filter((d) => chosen.has(d.id)).length
  const allChecked = matches.length > 0 && checkedCount === matches.length
  useEffect(() => {
    if (allCheck.current) allCheck.current.indeterminate = checkedCount > 0 && !allChecked
  }, [checkedCount, allChecked])
  const trees = useMemo(
    () => ({
      zotero: sourceFolders(state.folders, 'zotero'),
      other: sourceFolders(state.folders, 'other'),
    }),
    [state.folders],
  )
  const counts = useMemo(() => {
    const result = new Map<string, number>()
    for (const source of ['zotero', 'other'] as const) {
      result.set('source:' + source, state.documents.filter((d) => fromSource(d, source)).length)
      for (const id of ['none', ...trees[source].map((f) => f.id)]) {
        result.set(
          source + ':' + id,
          filterBooklistDocuments(state, { kind: 'folder', source, id }, []).length,
        )
      }
    }
    return result
  }, [state.documents, state.folders, trees])
  function navigate(next: BooklistScope) {
    setScope(next)
    setQuery('')
    setLimit(80)
    list.current?.scrollTo(0, 0)
  }
  function toggle(id: string) {
    setExpanded((previous) => {
      const next = new Set(previous)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }
  function treeRow(
    id: string,
    name: string,
    count: number,
    next: BooklistScope,
    depth: number,
    children?: ReactNode,
  ) {
    const active =
      scope.kind === next.kind &&
      (next.kind === 'source'
        ? scope.kind === 'source' && scope.source === next.source
        : next.kind === 'folder' &&
          scope.kind === 'folder' &&
          scope.id === next.id &&
          scope.source === next.source)
    return (
      <div key={id}>
        <div
          className={'booklist-folder-row' + (active ? ' active' : '')}
          style={{ paddingLeft: 6 + depth * 14 }}
        >
          {children ? (
            <button
              type="button"
              className="booklist-toggle"
              aria-label={`${expanded.has(id) ? '收起' : '展开'} ${name}`}
              aria-expanded={expanded.has(id)}
              onClick={() => toggle(id)}
            >
              {expanded.has(id) ? '▾' : '▸'}
            </button>
          ) : (
            <span className="booklist-toggle-space" />
          )}
          <button
            type="button"
            className="booklist-folder"
            aria-label={`筛选 ${name}`}
            aria-pressed={active}
            title={
              next.kind === 'folder' && next.id !== 'none'
                ? folderPath(trees[next.source === 'zotero' ? 'zotero' : 'other'], next.id)
                : name
            }
            onClick={() => navigate(next)}
          >
            <svg aria-hidden="true" width="15" height="15" viewBox="0 0 20 20" fill="none">
              <path
                d="M2.5 5.5h5l1.5 2h8.5v9h-15zM2.5 8h15"
                stroke="currentColor"
                strokeWidth="1.3"
                strokeLinejoin="round"
              />
            </svg>
            <span>{name}</span>
            <small>{count}</small>
          </button>
        </div>
        {children && expanded.has(id) && children}
      </div>
    )
  }
  function tree(source: 'zotero' | 'other', parent: string | null = null, depth = 1): ReactNode {
    return trees[source]
      .filter((f) => f.parent_id === parent)
      .map((f) =>
        treeRow(
          source + ':' + f.id,
          f.name,
          counts.get(source + ':' + f.id) ?? 0,
          { kind: 'folder', source, id: f.id },
          depth,
          trees[source].some((child) => child.parent_id === f.id) ? tree(source, f.id, depth + 1) : undefined,
        ),
      )
  }
  const sourceName = scope.kind !== 'selected' && scope.source === 'zotero' ? 'Zotero 文献' : '其他文献'
  const title =
    scope.kind === 'selected'
      ? '已选文献'
      : scope.kind === 'source'
        ? scope.source === 'all'
          ? '全部文献'
          : sourceName
        : sourceName +
          ' / ' +
          (scope.id === 'none'
            ? '未分类'
            : folderPath(trees[scope.source === 'zotero' ? 'zotero' : 'other'], scope.id))
  return (
    <div className="booklist-picker">
      <nav className="booklist-sources" aria-label="按来源和文件夹筛选文献">
        <button
          type="button"
          className={
            'booklist-shortcut' + (scope.kind === 'source' && scope.source === 'all' ? ' active' : '')
          }
          onClick={() => navigate({ kind: 'source', source: 'all' })}
        >
          <span>全部文献</span>
          <small>{state.documents.length}</small>
        </button>
        <button
          type="button"
          className={'booklist-shortcut' + (scope.kind === 'selected' ? ' active' : '')}
          onClick={() => navigate({ kind: 'selected' })}
        >
          <span>已选文献</span>
          <small>{selected.length}</small>
        </button>
        <div className="booklist-source-heading">按文件夹选择</div>
        {(['zotero', 'other'] as const).map((source) =>
          treeRow(
            'source:' + source,
            source === 'zotero' ? 'Zotero 文献' : '其他文献',
            counts.get('source:' + source) ?? 0,
            { kind: 'source', source },
            0,
            <>
              {tree(source)}
              {(counts.get(source + ':none') ?? 0) > 0 &&
                treeRow(
                  source + ':none',
                  '未分类',
                  counts.get(source + ':none')!,
                  { kind: 'folder', source, id: 'none' },
                  1,
                )}
            </>,
          ),
        )}
      </nav>
      <section className="booklist-results" aria-label="可加入书单的文献">
        <div className="booklist-search">
          <div className="booklist-breadcrumb" title={title}>
            {title}
          </div>
          <input
            aria-label="搜索当前范围的文献"
            placeholder="搜索标题、作者或 DOI"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value)
              setLimit(80)
              list.current?.scrollTo(0, 0)
            }}
          />
        </div>
        <div className="booklist-list-heading">
          <label>
            <input
              ref={allCheck}
              type="checkbox"
              aria-label={`全选本次筛选的 ${matches.length} 篇文献`}
              checked={allChecked}
              disabled={!matches.length}
              onChange={(e) =>
                onChange(
                  selectMatching(
                    selected,
                    matches.map((d) => d.id),
                    e.target.checked,
                  ),
                )
              }
            />
            <span>全选结果 · {matches.length} 篇</span>
          </label>
          <small>
            {scope.kind === 'folder' && scope.id !== 'none' ? '含子文件夹 · ' : ''}
            已选 {checkedCount} 篇
          </small>
        </div>
        <div className="booklist-documents" ref={list}>
          {matches.slice(0, limit).map((d) => (
            <label className={'booklist-document' + (chosen.has(d.id) ? ' selected' : '')} key={d.id}>
              <input
                type="checkbox"
                aria-label={`选择文献 ${d.title}`}
                checked={chosen.has(d.id)}
                onChange={(e) => onChange(selectMatching(selected, [d.id], e.target.checked))}
              />
              <span className="booklist-document-info">
                <span className="booklist-document-title" title={d.title}>
                  {d.title}
                </span>
                <small title={d.authors}>
                  {[d.authors, d.zotero?.items?.[0]?.date, d.format?.toUpperCase()]
                    .filter(Boolean)
                    .join(' · ')}
                </small>
              </span>
              {d.zotero?.currentVersion === false && <small className="booklist-status">旧版本</small>}
              {d.state !== 'ready' && (
                <small className={'booklist-status ' + (d.state === 'failed' ? 'danger-text' : '')}>
                  {stateLabels[d.state] ?? d.state}
                </small>
              )}
            </label>
          ))}
          {!matches.length && (
            <div className="booklist-empty">
              {query
                ? '没有匹配的文献，试试其他关键词。'
                : scope.kind === 'selected'
                  ? '还没有选择文献。先从左侧选一个文件夹。'
                  : '这个范围内还没有已导入的文献。'}
            </div>
          )}
          {matches.length > limit && (
            <button type="button" className="load-more" onClick={() => setLimit(limit + 80)}>
              继续显示（还有 {matches.length - limit} 篇）
            </button>
          )}
        </div>
      </section>
    </div>
  )
}
