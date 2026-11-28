import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { empty } from '../web/api.ts'
import { filterBooklistDocuments, selectMatching, sourceFolders } from '../web/booklist-selection.ts'
import { BooklistPicker } from '../web/BooklistPicker.tsx'

const folders = [
  {
    id: 'root',
    name: '用户改过的根目录名字',
    parent_id: null,
    created_by: 'zotero-sync',
  },
  { id: 'area', name: '光学', parent_id: 'root', created_by: 'zotero-sync' },
  { id: 'child', name: '成像', parent_id: 'area', created_by: 'zotero-sync' },
  { id: 'project', name: '课题', parent_id: 'root', created_by: 'zotero-sync' },
  { id: 'local', name: 'Zotero 文献', parent_id: null, created_by: 'browser' },
]
const zotero = {
  source: 'zotero',
  currentVersion: true,
  items: [{ doi: '10.1234/EXAMPLE', date: '2024' }],
}
const documents = [
  {
    id: 'one',
    title: 'Single Pixel Imaging',
    authors: 'Alice',
    folder_ids: ['child', 'project'],
    zotero,
    state: 'ready',
    format: 'pdf',
  },
  {
    id: 'two',
    title: 'Camera',
    authors: 'Bob',
    folder_ids: ['area'],
    zotero,
    state: 'processing',
    format: 'pdf',
  },
  {
    id: 'unfiled',
    title: 'Unknown',
    authors: '',
    folder_ids: ['root'],
    zotero,
    state: 'failed',
    format: 'pdf',
  },
  {
    id: 'local-book',
    title: 'Local book',
    authors: 'Carol',
    folder_ids: ['local', 'area'],
    state: 'ready',
    format: 'epub',
  },
]
const state = { ...empty, documents, folders }
const ids = (docs: any[]) => docs.map((d) => d.id)

describe('booklist selection by source and Zotero collection', () => {
  it('uses provenance rather than journal titles, folder names or cross-source memberships', () => {
    expect(ids(filterBooklistDocuments(state, { kind: 'source', source: 'zotero' }, []))).toEqual([
      'one',
      'two',
      'unfiled',
    ])
    expect(ids(filterBooklistDocuments(state, { kind: 'source', source: 'other' }, []))).toEqual([
      'local-book',
    ])
    expect(sourceFolders(folders, 'zotero').map((f) => [f.id, f.parent_id])).toEqual([
      ['area', null],
      ['child', 'area'],
      ['project', null],
    ])
    expect(sourceFolders(folders, 'other').map((f) => f.id)).toEqual(['local'])
    expect(folders[1].parent_id).toBe('root')
  })

  it('includes nested collections without duplicate papers or other-source papers', () => {
    expect(ids(filterBooklistDocuments(state, { kind: 'folder', source: 'zotero', id: 'area' }, []))).toEqual(
      ['one', 'two'],
    )
    expect(
      ids(filterBooklistDocuments(state, { kind: 'folder', source: 'zotero', id: 'child' }, [])),
    ).toEqual(['one'])
    expect(ids(filterBooklistDocuments(state, { kind: 'folder', source: 'zotero', id: 'none' }, []))).toEqual(
      ['unfiled'],
    )
  })

  it('searches multiple words, authors and DOI without removing the active source boundary', () => {
    expect(
      ids(filterBooklistDocuments(state, { kind: 'source', source: 'zotero' }, [], ' ALICE pixel ')),
    ).toEqual(['one'])
    expect(
      filterBooklistDocuments(state, { kind: 'source', source: 'zotero' }, [], '10.1234/example'),
    ).toHaveLength(3)
    expect(filterBooklistDocuments(state, { kind: 'source', source: 'zotero' }, [], 'Carol')).toEqual([])
  })

  it('accumulates across folders and removes only the matching selection', () => {
    const first = selectMatching(['local-book'], ['one', 'two'], true)
    const second = selectMatching(first, ['one'], true)
    expect(second).toEqual(['local-book', 'one', 'two'])
    expect(selectMatching(second, ['one'], false)).toEqual(['local-book', 'two'])
    expect(ids(filterBooklistDocuments(state, { kind: 'selected' }, second))).toEqual([
      'one',
      'two',
      'local-book',
    ])
  })

  it('selects all results beyond the display page and retains failed or older selected versions', () => {
    const selected = selectMatching(
      ['older', 'unfiled'],
      Array.from({ length: 185 }, (_, i) => 'paper-' + i),
      true,
    )
    expect(selected).toHaveLength(187)
    expect(selected).toContain('paper-184')
    expect(selected).toContain('older')
    expect(selected).toContain('unfiled')
  })

  it('starts edits on the complete existing selection, including papers from other sources', () => {
    const html = renderToStaticMarkup(
      <BooklistPicker
        state={state}
        selected={['one', 'local-book', 'unfiled']}
        editing
        onChange={() => {}}
      />,
    )
    expect(html).toContain('选择文献 Local book')
    expect(html).toContain('选择文献 Single Pixel Imaging')
    expect(html).toContain('失败')
    expect(html).not.toContain('选择文献 Camera')
  })

  it('keeps empty libraries usable for creating an empty booklist', () => {
    const html = renderToStaticMarkup(<BooklistPicker state={empty} selected={[]} onChange={() => {}} />)
    expect(html).toContain('这个范围内还没有已导入的文献')
    expect(html).toContain('全选本次筛选的 0 篇文献')
  })
})
