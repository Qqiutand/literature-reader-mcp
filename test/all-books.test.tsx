import { afterEach, expect, it } from 'vitest'
import { Client, InMemoryTransport } from '@modelcontextprotocol/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { Store } from '../src/store.ts'
import { ALL_BOOKS_REF, keySchema, permissions } from '../src/types.ts'
import { invoke, makeServer } from '../src/mcp.ts'
import { managedSetFolders, proposeManagement } from '../src/management-plans.ts'
import { createApp } from '../src/server.ts'
import { SetGrantPicker } from '../web/SetFolders.tsx'
import { empty } from '../web/api.ts'
import { add, fixture, temp } from './helpers.ts'

const opened: Store[] = []
afterEach(() => opened.splice(0).forEach((s) => s.close()))
async function setup() {
  const f = await fixture()
  opened.push(f.store)
  return f
}
const call = (store: Store, keyId: string, name: string, args: any = {}): any =>
  invoke(store, keyId, name, args, 'http://localhost:3210')

it('defaults to scoped access, dynamically covers orphan/future books, and preserves grants and tokens when toggled', async () => {
  const { store } = await setup()
  const a = add(store, 'Book in list'),
    b = add(store, 'Orphan'),
    folder = store.saveSetFolder(null, 'Project', null),
    set = store.saveSet(null, 'Project books', [a.id], folder.id),
    grants = [{ folderId: folder.id, recursive: true }],
    key = store.saveKey(null, 'Manager', ['read'], [], grants)
  expect(key.allBooks).toBe(false)
  expect(store.accessible(key.id)).toEqual(new Set([a.id]))
  expect(() => store.authorizeDocument(key.id, b.id)).toThrow(/授权范围/)
  const full = store.saveKey(key.id, key.name, key.permissions, key.setIds, key.folderGrants, true)
  expect(full.token_secret).toBe(key.token_secret)
  expect(full.folderGrants).toEqual(grants)
  expect(full.permissions).toEqual(['read'])
  const later = add(store, 'Future import'),
    laterSet = store.saveSet(null, 'Future set', [])
  expect(store.accessible(key.id)).toEqual(new Set([a.id, b.id, later.id]))
  expect(store.key(key.id).effectiveSetIds.sort()).toEqual([set.id, laterSet.id].sort())
  store.removeDocument(later.id)
  expect(store.accessible(key.id).has(later.id)).toBe(false)
  const internal = add(store, 'Internal attachment parse')
  store.run('UPDATE documents SET in_library=0 WHERE id=?', internal.id)
  store.addAttachment(b.id, {
    name: 'supplement.epub',
    mediaType: 'application/epub+zip',
    hash: internal.hash,
    size: 1,
    text: null,
    parsedDocumentId: internal.id,
  })
  expect(store.accessible(key.id).has(internal.id)).toBe(false)
  expect(() =>
    call(store, key.id, 'reader_read_passage', { setRef: ALL_BOOKS_REF, documentRef: internal.id }),
  ).toThrow(/授权范围/)
  const attachment = store.attachments(b.id)[0]
  expect(
    JSON.stringify(
      call(store, key.id, 'reader_read_attachment', {
        setRef: ALL_BOOKS_REF,
        documentRef: b.id,
        attachmentRef: attachment.id,
      }),
    ),
  ).toContain('Probability and random variables.')
  const scoped = store.saveKey(key.id, key.name, key.permissions, key.setIds, key.folderGrants, false)
  expect(scoped.allBooks).toBe(false)
  expect(scoped.token_secret).toBe(key.token_secret)
  expect(store.accessible(key.id)).toEqual(new Set([a.id]))
  expect(scoped.effectiveSetIds).toEqual([set.id])
})

it('migrates old keys as scoped and persists explicit all-books scope across restart', async () => {
  const { store, root } = await fixture()
  const book = add(store),
    set = store.saveSet(null, 'Books', [book.id]),
    key = store.saveKey(null, 'Legacy', ['read'], [set.id])
  store.db.exec('ALTER TABLE keys DROP COLUMN all_books')
  store.close()
  const migrated = new Store(root)
  try {
    expect(migrated.key(key.id).allBooks).toBe(false)
    expect(migrated.key(key.id).token_secret).toBe(key.token_secret)
    expect(migrated.key(key.id).setIds).toEqual([set.id])
    migrated.saveKey(key.id, key.name, ['read'], [set.id], [], true)
    // Older callers omitting the new field do not silently change existing scope.
    expect(migrated.saveKey(key.id, 'Renamed key', ['read'], [set.id]).allBooks).toBe(true)
  } finally {
    migrated.close()
  }
  const reopened = new Store(root)
  opened.push(reopened)
  expect(reopened.key(key.id).allBooks).toBe(true)
  expect(reopened.key(key.id).token_secret).toBe(key.token_secret)
})

it('provides a paginated virtual view without persisting a set, and rejects forged all-books access', async () => {
  const { store } = await setup()
  const a = add(store, 'A'),
    b = add(store, 'B'),
    set = store.saveSet(null, 'Only A', [a.id]),
    scoped = store.saveKey(null, 'Scoped', ['read'], [set.id]),
    full = store.saveKey(null, 'All', ['read'], [], [], true)
  const first = call(store, full.id, 'reader_list_sets', { limit: 1 })
  expect(first).toMatchObject({ allBooks: true, total: 2, nextOffset: 1 })
  expect(first.items[0]).toMatchObject({ setRef: ALL_BOOKS_REF, isLibraryView: true, documentCount: 2 })
  expect(call(store, full.id, 'reader_list_sets', { offset: 1 }).items[0].setRef).toBe(set.id)
  expect(store.sets()).toHaveLength(1)
  const page = call(store, full.id, 'reader_list_documents', { setRef: ALL_BOOKS_REF, limit: 1 })
  const next = call(store, full.id, 'reader_list_documents', {
    setRef: ALL_BOOKS_REF,
    offset: page.nextOffset,
    limit: 1,
  })
  expect(new Set([...page.items, ...next.items].map((d) => d.documentRef))).toEqual(new Set([a.id, b.id]))
  expect(next.nextOffset).toBeNull()
  expect(JSON.stringify(first)).not.toContain(full.token_secret)
  expect(call(store, scoped.id, 'reader_list_sets').items.some((s: any) => s.isLibraryView)).toBe(false)
  expect(() => call(store, scoped.id, 'reader_list_documents', { setRef: ALL_BOOKS_REF })).toThrow(
    /未授权全部/,
  )
  expect(() => call(store, scoped.id, 'reader_read_passage', { setRef: set.id, documentRef: b.id })).toThrow(
    /授权范围/,
  )
  // Choosing a specific real set still narrows a full-library key's read.
  expect(() => call(store, full.id, 'reader_read_passage', { setRef: set.id, documentRef: b.id })).toThrow(
    /授权范围/,
  )
})

it('reads, searches, renames and summarizes unlisted books using existing tools while respecting each permission', async () => {
  const { store } = await setup()
  const book = add(store, 'No list', 'Searchable orphan book text.'),
    key = store.saveKey(null, 'Admin', [...permissions], [], [], true),
    readOnly = store.saveKey(null, 'Read only', ['read'], [], [], true),
    scope = { setRef: ALL_BOOKS_REF, documentRef: book.id }
  expect(
    call(store, key.id, 'reader_search_passages', { setRef: ALL_BOOKS_REF, query: 'orphan' }).results[0]
      .documentRef,
  ).toBe(book.id)
  expect(JSON.stringify(call(store, key.id, 'reader_read_passage', { ...scope, startOrdinal: 1 }))).toContain(
    'Searchable orphan',
  )
  expect(call(store, key.id, 'reader_get_outline', scope).document.documentRef).toBe(book.id)
  expect(call(store, key.id, 'reader_list_attachments', scope).items).toEqual([])
  expect(() =>
    call(store, readOnly.id, 'reader_rename_document', {
      ...scope,
      title: 'No',
      expectedVersion: book.version,
    }),
  ).toThrow(/权限/)
  const changed = call(store, key.id, 'reader_rename_document', {
    ...scope,
    title: 'Managed orphan',
    expectedVersion: book.version,
  })
  expect(changed.title).toBe('Managed orphan')
  expect(() =>
    call(store, key.id, 'reader_rename_document', {
      ...scope,
      title: 'Stale',
      expectedVersion: book.version,
    }),
  ).toThrow(/修改/)
  call(store, key.id, 'reader_write_summary', {
    ...scope,
    summary: 'An AI overview.',
    expectedVersion: changed.version,
  })
  expect(call(store, key.id, 'reader_get_outline', scope).summary).toMatchObject({
    text: 'An AI overview.',
    source: 'ai',
  })
  expect(store.sets()).toHaveLength(0)
})

it('lets the full-library organizer use existing empty branches without moving or classifying before approval', async () => {
  const { store } = await setup()
  const book = add(store),
    original = store.createFolder('Original', null),
    emptyFolder = store.createFolder('Existing empty branch', null),
    key = store.saveKey(null, 'Manager', ['organize'], [], [], true)
  store.move(book.id, original.id)
  expect(call(store, key.id, 'reader_list_folders').items.map((f: any) => f.folderRef)).toContain(
    emptyFolder.id,
  )
  const p = call(store, key.id, 'reader_propose_organization', {
    operations: [{ kind: 'add_document_folders', documentRef: book.id, folderRefs: [emptyFolder.id] }],
  })
  expect(p.requiresUserApproval).toBe(true)
  expect(store.document(book.id).folder_ids).toEqual([original.id])
  store.decide(p.id, true)
  expect(new Set(store.document(book.id).folder_ids)).toEqual(new Set([original.id, emptyFolder.id]))
  const stale = call(store, key.id, 'reader_propose_organization', {
    operations: [{ kind: 'remove_document_folders', documentRef: book.id, folderRefs: [emptyFolder.id] }],
  })
  store.saveKey(key.id, key.name, key.permissions, [], [], false)
  expect(() => store.decide(stale.id, true)).toThrow(/授权范围/)
  expect(store.proposal(stale.id).status).toBe('pending')
  expect(store.document(book.id).folder_ids).toHaveLength(2)
})

it('allows approved renaming of populated branches only when every contained book is authorized', async () => {
  const { store } = await setup()
  const root = store.createFolder('Mathematics', null),
    child = store.createFolder('Probability', root.id),
    listed = add(store, 'Listed book'),
    orphan = add(store, 'Unlisted book'),
    set = store.saveSet(null, 'Reading', [listed.id]),
    scoped = store.saveKey(null, 'Scoped', ['organize', 'manage_library_folders'], [set.id]),
    full = store.saveKey(null, 'Admin', ['organize'], [], [], true)
  store.move(listed.id, child.id)
  store.move(orphan.id, child.id)
  const operations = [{ kind: 'rename_folder', folderRef: root.id, name: '01-Mathematics' }]
  expect(() => call(store, scoped.id, 'reader_propose_organization', { operations })).toThrow(/未授权文献/)
  const plan = call(store, full.id, 'reader_propose_organization', { operations })
  expect(plan.requiresUserApproval).toBe(true)
  expect(store.folder(root.id).name).toBe('Mathematics')
  store.decide(plan.id, true)
  expect(store.folder(root.id).name).toBe('01-Mathematics')
  expect(store.document(listed.id).folder_ids).toEqual([child.id])
  expect(store.document(orphan.id).folder_ids).toEqual([child.id])
  expect(store.getSet(set.id).documentIds).toEqual([listed.id])
  const pending = call(store, full.id, 'reader_propose_organization', {
    operations: [{ kind: 'rename_folder', folderRef: root.id, name: '02-Mathematics' }],
  })
  store.saveKey(full.id, full.name, full.permissions, [set.id], [], false)
  expect(() => store.decide(pending.id, true)).toThrow(/未授权文献/)
  expect(store.folder(root.id).name).toBe('01-Mathematics')
})

it('manages real booklists and all booklist folders, but never edits the virtual view or changes key grants', async () => {
  const { store } = await setup()
  const book = add(store, 'Unlisted'),
    folder = store.saveSetFolder(null, 'Empty set folder', null),
    key = store.saveKey(null, 'Manager', ['manage_sets'], [], [], true)
  expect(managedSetFolders(store, key.id).map((f) => f.folderRef)).toContain(folder.id)
  const p = proposeManagement(store, key.id, 'sets', {
    operations: [
      { kind: 'create_set', name: 'Created by admin', documentRefs: [book.id], folderRef: folder.id },
    ],
  })
  expect(store.sets()).toHaveLength(0)
  store.decide(p.id, true)
  const created = store.sets()[0]
  expect(store.resolveSet(key.id, created.id).documentIds).toEqual([book.id])
  expect(store.key(key.id).setIds).toEqual([])
  for (const op of [
    { kind: 'rename_set', setRef: ALL_BOOKS_REF, name: 'Wrong' },
    { kind: 'move_set', setRef: ALL_BOOKS_REF, folderRef: folder.id },
    { kind: 'delete_set', setRef: ALL_BOOKS_REF },
    { kind: 'change_set_members', setRef: ALL_BOOKS_REF, addDocumentRefs: [book.id] },
  ])
    expect(() => proposeManagement(store, key.id, 'sets', { operations: [op] })).toThrow(/动态入口/)
  const rename = proposeManagement(store, key.id, 'sets', {
    operations: [{ kind: 'rename_set', setRef: created.id, name: 'Renamed' }],
  })
  store.decide(rename.id, true)
  expect(store.getSet(created.id).name).toBe('Renamed')
  const remove = proposeManagement(store, key.id, 'sets', {
    operations: [{ kind: 'delete_set', setRef: created.id }],
  })
  store.decide(remove.id, true)
  expect(store.sets()).toHaveLength(0)
  expect(store.document(book.id).title).toBe('Unlisted')
})

it('manages attachments on orphan books and rejects stale full-library authorization at confirmation', async () => {
  const { store } = await setup()
  const book = add(store),
    key = store.saveKey(null, 'Manager', ['read', 'manage_attachments'], [], [], true)
  const p = proposeManagement(store, key.id, 'attachments', {
    operations: [{ kind: 'add_note', documentRef: book.id, name: 'overview.md', text: 'A complete note.' }],
  })
  expect(store.attachments(book.id)).toEqual([])
  store.decide(p.id, true)
  const note = store.attachments(book.id)[0]
  expect(
    call(store, key.id, 'reader_read_attachment', {
      setRef: ALL_BOOKS_REF,
      documentRef: book.id,
      attachmentRef: note.id,
    }).text,
  ).toContain('A complete note.')
  const pending = proposeManagement(store, key.id, 'attachments', {
    operations: [{ kind: 'rename_attachment', documentRef: book.id, attachmentRef: note.id, name: 'new.md' }],
  })
  store.saveKey(key.id, key.name, key.permissions, [], [], false)
  expect(() => store.decide(pending.id, true)).toThrow(/授权范围/)
  expect(store.attachment(book.id, note.id).name).toBe('overview.md')
})

it('rechecks full-library scope and revocation on existing MCP sessions without widening tool permissions', async () => {
  const { store } = await setup()
  const book = add(store),
    key = store.saveKey(null, 'Read all', ['read'], [], [], true),
    server = makeServer(store, key.id, 'http://localhost:3210'),
    client = new Client({ name: 'all-books-test', version: '1' }),
    [a, b] = InMemoryTransport.createLinkedPair()
  try {
    await server.connect(b)
    await client.connect(a)
    const tools = (await client.listTools()).tools
    expect(tools).toHaveLength(8)
    expect(tools.some((t) => /propose|rename|write|execute|approve/.test(t.name))).toBe(false)
    const read = () =>
      client.callTool({ name: 'reader_list_documents', arguments: { setRef: ALL_BOOKS_REF } })
    expect(JSON.stringify(await read())).toContain(book.id)
    store.saveKey(key.id, key.name, key.permissions, [], [], false)
    expect((await read()).isError).toBe(true)
    store.saveKey(key.id, key.name, key.permissions, [], [], true)
    expect((await read()).isError).not.toBe(true)
    store.run('UPDATE keys SET revoked=1 WHERE id=?', key.id)
    expect((await read()).isError).toBe(true)
  } finally {
    await client.close()
    await server.close()
  }
})

it('saves scope only via the browser management API, preserves tokens, and rejects malformed or bearer changes', async () => {
  const service = await createApp({ dataDir: await temp(), port: 3210, queue: false }),
    http = service.app.listen(0, '127.0.0.1')
  await new Promise<void>((r) => http.once('listening', r))
  const url = `http://127.0.0.1:${(http.address() as any).port}`
  try {
    const boot = await fetch(url + '/api/bootstrap'),
      headers = {
        'Content-Type': 'application/json',
        Cookie: boot.headers.get('set-cookie')!.split(';')[0],
        'X-Reader-CSRF': (await boot.json()).csrf,
      },
      body = { name: 'Manager', permissions: ['read'], setIds: [] }
    const created = await fetch(url + '/api/keys', { method: 'POST', headers, body: JSON.stringify(body) })
    expect(created.status).toBe(200)
    const key = await created.json()
    expect(key.allBooks).toBe(false)
    const write = (data: any, overrides: Record<string, string> = {}) =>
      fetch(`${url}/api/keys/${key.id}`, {
        method: 'PUT',
        headers: { ...headers, ...overrides },
        body: JSON.stringify(data),
      })
    expect(
      (await write({ ...body, allBooks: true }, { Authorization: 'Bearer ' + key.token_secret })).status,
    ).toBe(403)
    expect((await write({ ...body, allBooks: true }, { 'X-Reader-CSRF': '' })).status).toBe(403)
    expect((await write({ ...body, allBooks: 'true' })).status).toBe(400)
    expect(service.store.key(key.id).allBooks).toBe(false)
    const full = await (await write({ ...body, allBooks: true })).json()
    expect(full.allBooks).toBe(true)
    expect(full.token_secret).toBe(key.token_secret)
    expect(full.permissions).toEqual(['read'])
    expect((await (await write({ ...body, allBooks: false })).json()).allBooks).toBe(false)
    expect(keySchema.safeParse({ ...body, allBooks: true }).success).toBe(true)
  } finally {
    http.closeAllConnections()
    await new Promise<void>((r) => http.close(() => r()))
    await service.close()
  }
})

it('renders an explicit opt-in and disables but preserves individual booklist choices when full scope is enabled', () => {
  const props = {
    state: {
      ...empty,
      documents: [{ id: 'doc_example123' }],
      sets: [{ id: 'set_example123', name: 'Existing', folder_id: null, documentIds: ['doc_example123'] }],
    },
    setIds: ['set_example123'],
    onSetIds: () => {},
    grants: [],
    onGrants: () => {},
    onAllBooks: () => {},
  }
  const scoped = renderToStaticMarkup(<SetGrantPicker {...props} allBooks={false} />)
  expect(scoped).toContain('全部书籍（包含今后导入）')
  expect(scoped).not.toContain('<fieldset disabled=""')
  expect(scoped).toMatch(/type="checkbox"\/>全部书籍/)
  const full = renderToStaticMarkup(<SetGrantPicker {...props} allBooks={true} />)
  expect(full).toContain('<fieldset disabled=""')
  expect(full).toContain('Existing')
  expect(full).toContain('取消“全部书籍”后恢复')
  expect(full).toMatch(/type="checkbox" checked=""\/>全部书籍/)
})
