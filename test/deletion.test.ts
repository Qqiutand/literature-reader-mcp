import { it, expect } from 'vitest'
import { fixture, add, temp } from './helpers.ts'
import { createApp } from '../src/server.ts'
import { invoke } from '../src/mcp.ts'

it('deletes only set relations, promotes folder contents, revokes deleted directory grants and preserves documents', async () => {
  const { store } = await fixture()
  try {
    const doc = add(store)
    const parent = store.saveSetFolder(null, 'Parent', null)
    const child = store.saveSetFolder(null, 'Child', parent.id)
    const nested = store.saveSetFolder(null, 'Nested', child.id)
    const set = store.saveSet(null, 'Set', [doc.id], child.id)
    const key = store.saveKey(null, 'Reader', ['read'], [], [{ folderId: child.id, recursive: true }])
    expect(store.authorizedSets(key.id)).toHaveLength(1)
    store.deleteFolder(child.id, 'sets')
    expect(store.getSet(set.id).folder_id).toBe(parent.id)
    expect(store.setFolder(nested.id).parent_id).toBe(parent.id)
    expect(store.key(key.id).folderGrants).toHaveLength(0)
    expect(store.authorizedSets(key.id)).toHaveLength(0)
    store.saveKey(key.id, key.name, ['read'], [set.id])
    store.deleteSet(set.id)
    expect(store.key(key.id).setIds).toHaveLength(0)
    expect(store.listDocuments()).toHaveLength(1)
    expect(store.document(doc.id).state).toBe('ready')
    const f = store.createFolder('A', null)
    const sub = store.createFolder('B', f.id)
    store.move(doc.id, f.id)
    store.deleteFolder(f.id, 'documents')
    expect(store.document(doc.id).folder_id).toBeNull()
    expect(store.folder(sub.id).parent_id).toBeNull()
  } finally {
    store.close()
  }
})

it('rejects folder collisions and rolls back batch removals, while detach immediately removes MCP access', async () => {
  const { store } = await fixture()
  try {
    const doc = add(store)
    const f = store.createFolder('Root', null)
    store.createFolder('Same', f.id)
    store.createFolder('Same', null)
    expect(() => store.deleteFolder(f.id, 'documents')).toThrow(/同名/)
    expect(store.folder(f.id).name).toBe('Root')
    const set = store.saveSet(null, 'Set', [doc.id])
    const key = store.saveKey(null, 'Reader', ['read'], [set.id])
    const a = store.addAttachment(doc.id, {
      name: 'note.md',
      mediaType: 'text/markdown',
      hash: 'a'.repeat(64),
      size: 5,
      text: 'alpha',
    }).attachment
    expect(
      invoke(store, key.id, 'reader_list_attachments', { setRef: set.id, documentRef: doc.id }, 'x'),
    ).toMatchObject({ total: 1 })
    store.deleteAttachment(doc.id, a.id)
    expect(() =>
      invoke(
        store,
        key.id,
        'reader_read_attachment',
        { setRef: set.id, documentRef: doc.id, attachmentRef: a.id },
        'x',
      ),
    ).toThrow()
    expect(() => store.removeDocuments([doc.id, 'doc_missing123'])).toThrow()
    expect(store.getSet(set.id).documentIds).toContain(doc.id)
    store.removeDocument(doc.id)
    expect(store.listDocuments()).toHaveLength(0)
    expect(store.getSet(set.id).documentIds).toHaveLength(0)
    expect(store.document(doc.id).state).toBe('ready')
    expect(() =>
      invoke(store, key.id, 'reader_read_passage', { setRef: set.id, documentRef: doc.id }, 'x'),
    ).toThrow()
    expect(add(store).id).toBe(doc.id)
    expect(store.listDocuments()).toHaveLength(1)
  } finally {
    store.close()
  }
})

it('requires browser CSRF and explicit promotion policy for destructive management routes', async () => {
  const s = await createApp({ dataDir: await temp(), port: 3210, queue: false })
  const server = s.app.listen(0, '127.0.0.1')
  await new Promise<void>((r) => server.once('listening', r))
  const url = `http://127.0.0.1:${(server.address() as any).port}`
  try {
    const doc = add(s.store)
    const set = s.store.saveSet(null, 'Set', [doc.id])
    const folder = s.store.saveSetFolder(null, 'Folder', null)
    const key = s.store.saveKey(null, 'Key', ['read'], [set.id])
    expect((await fetch(url + '/api/sets/' + set.id, { method: 'DELETE' })).status).toBe(401)
    const bootstrap = await fetch(url + '/api/bootstrap')
    const headers = {
      'Content-Type': 'application/json',
      Cookie: bootstrap.headers.get('set-cookie')!.split(';')[0],
      'X-Reader-CSRF': (await bootstrap.json()).csrf,
    }
    expect(
      (
        await fetch(url + '/api/sets/' + set.id, {
          method: 'DELETE',
          headers: { ...headers, 'X-Reader-CSRF': '' },
        })
      ).status,
    ).toBe(403)
    expect(
      (
        await fetch(url + '/api/sets/' + set.id, {
          method: 'DELETE',
          headers: { ...headers, Authorization: 'Bearer ' + key.token_secret },
        })
      ).status,
    ).toBe(403)
    expect(
      (await fetch(url + '/api/set-folders/' + folder.id, { method: 'DELETE', headers, body: '{}' })).status,
    ).toBe(400)
    expect(
      (
        await fetch(url + '/api/set-folders/' + folder.id, {
          method: 'DELETE',
          headers,
          body: JSON.stringify({ policy: 'promote_contents' }),
        })
      ).status,
    ).toBe(200)
    expect((await fetch(url + '/api/sets/' + set.id, { method: 'DELETE', headers })).status).toBe(200)
    expect(
      (
        await fetch(url + '/api/documents/remove', {
          method: 'POST',
          headers,
          body: JSON.stringify({ documentIds: [doc.id], policy: 'remove_from_library' }),
        })
      ).status,
    ).toBe(200)
    expect(s.store.listDocuments()).toHaveLength(0)
  } finally {
    server.closeAllConnections()
    await new Promise<void>((r) => server.close(() => r()))
    await s.close()
  }
})
