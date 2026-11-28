import { describe, it, expect } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { Store } from '../src/store.ts'
import { invoke } from '../src/mcp.ts'
import { createApp } from '../src/server.ts'
import { folderMembershipSchema } from '../src/types.ts'
import { inDocumentFolder, documentFolderIds, empty } from '../web/api.ts'
import { DocumentFolderBadges } from '../web/DocumentFolders.tsx'
import { DocumentFoldersDialog, FolderMultiSelect } from '../web/DocumentFolders.tsx'
import { add, fixture, temp, epub } from './helpers.ts'

describe('multiple document classifications', () => {
  it('migrates legacy locations once and preserves unclassified and removed memberships after reopening', async () => {
    const { store, root } = await fixture()
    const a = add(store, 'Classified'),
      b = add(store, 'Unclassified')
    const folder = store.createFolder('Legacy', null)
    store.run('UPDATE documents SET folder_id=? WHERE id=?', folder.id, a.id)
    store.run('DROP TABLE document_folders')
    store.run("DELETE FROM settings WHERE name='document-folders-migrated'")
    store.close()
    const migrated = new Store(root)
    expect(migrated.document(a.id).folder_ids).toEqual([folder.id])
    expect(migrated.document(b.id).folder_ids).toEqual([])
    migrated.changeDocumentFolders([a.id], [folder.id], 'remove')
    expect(migrated.document(a.id).folder_id).toBeNull()
    migrated.close()
    const reopened = new Store(root)
    try {
      expect(reopened.document(a.id).folder_ids).toEqual([])
      expect(reopened.folder(folder.id).name).toBe('Legacy')
      expect(reopened.listDocuments()).toHaveLength(2)
    } finally {
      reopened.close()
    }
  })

  it('adds/removes/replaces associations while sharing files, summaries, attachments and set grants', async () => {
    const { store } = await fixture()
    try {
      let doc = add(store)
      const a = store.createFolder('Physics', null),
        b = store.createFolder('Hardware', null)
      const set = store.saveSet(null, 'Reading', [doc.id]),
        key = store.saveKey(null, 'Read', ['read'], [set.id])
      doc = store.saveSummary(doc.id, 'Shared summary', doc.version, 'browser', 'human')
      store.addAttachment(doc.id, {
        name: 'note.md',
        mediaType: 'text/markdown',
        hash: 'a'.repeat(64),
        size: 4,
        text: 'note',
      })
      const before = store.document(doc.id),
        attachments = store.attachments(doc.id),
        jobs = store.jobs()
      store.changeDocumentFolders([doc.id], [a.id, b.id, a.id], 'add')
      expect(store.document(doc.id).folder_ids.sort()).toEqual([a.id, b.id].sort())
      const version = store.document(doc.id).version
      store.changeDocumentFolders([doc.id], [a.id], 'add')
      expect(store.document(doc.id).version).toBe(version)
      store.changeDocumentFolders([doc.id], [a.id], 'remove')
      expect(store.document(doc.id).folder_ids).toEqual([b.id])
      expect(inDocumentFolder(store.folders(), store.document(doc.id), 'none')).toBe(false)
      store.changeDocumentFolders([doc.id], [], 'replace')
      expect(store.document(doc.id).folder_ids).toEqual([])
      expect(inDocumentFolder(store.folders(), store.document(doc.id), 'none')).toBe(true)
      expect(store.document(doc.id)).toMatchObject({
        id: before.id,
        hash: before.hash,
        content_hash: before.content_hash,
        summary: before.summary,
      })
      expect(store.attachments(doc.id)).toEqual(attachments)
      expect(store.jobs()).toEqual(jobs)
      expect(store.getSet(set.id).documentIds).toEqual([doc.id])
      expect(store.authorizedSets(key.id).map((s) => s.id)).toEqual([set.id])
      expect(store.listDocuments()).toHaveLength(1)
    } finally {
      store.close()
    }
  })

  it('rolls back invalid and stale batch updates, including missing versions', async () => {
    const { store } = await fixture()
    try {
      const a = add(store, 'A'),
        b = add(store, 'B'),
        f = store.createFolder('F', null)
      expect(() => store.changeDocumentFolders([a.id, 'doc_missing123'], [f.id], 'add')).toThrow()
      expect(store.document(a.id).folder_ids).toEqual([])
      expect(() => store.changeDocumentFolders([a.id], [f.id, 'folder_missing123'], 'add')).toThrow()
      store.rename(b.id, 'Changed', b.version, 'browser')
      expect(() =>
        store.changeDocumentFolders([a.id, b.id], [f.id], 'add', { [a.id]: a.version, [b.id]: b.version }),
      ).toThrow()
      expect(() => store.changeDocumentFolders([a.id], [f.id], 'replace', {})).toThrow()
      expect(store.document(a.id).folder_ids).toEqual([])
      expect(
        folderMembershipSchema.safeParse({ documentIds: [a.id], folderIds: [], mode: 'add' }).success,
      ).toBe(false)
      expect(
        folderMembershipSchema.safeParse({ documentIds: [a.id], folderIds: [], mode: 'replace' }).success,
      ).toBe(true)
    } finally {
      store.close()
    }
  })

  it('deduplicates duplicate imports and preserves every other category on folder deletion', async () => {
    const { store } = await fixture()
    try {
      const doc = add(store),
        parent = store.createFolder('Physics', null),
        child = store.createFolder('Optics', parent.id),
        other = store.createFolder('Hardware', null)
      store.changeDocumentFolders([doc.id], [parent.id, child.id, other.id], 'add')
      const jobs = store.jobs().length
      const duplicate = store.addDocument({
        filename: 'renamed.epub',
        format: 'epub',
        hash: doc.hash,
        folderIds: [other.id],
        setIds: [],
      })
      expect(duplicate.duplicate).toBe(true)
      expect(duplicate.document.id).toBe(doc.id)
      expect(store.jobs()).toHaveLength(jobs)
      store.deleteFolder(child.id, 'documents')
      expect(store.document(doc.id).folder_ids.sort()).toEqual([parent.id, other.id].sort())
      store.deleteFolder(parent.id, 'documents')
      expect(store.document(doc.id).folder_ids).toEqual([other.id])
      store.deleteFolder(other.id, 'documents')
      expect(store.document(doc.id).folder_ids).toEqual([])
      expect(store.listDocuments()).toHaveLength(1)
    } finally {
      store.close()
    }
  })

  it('filters all branches and their ancestors once, and renders every membership in classification badges', async () => {
    const { store } = await fixture()
    try {
      const doc = add(store),
        parent = store.createFolder('Physics', null),
        a = store.createFolder('Optics', parent.id),
        b = store.createFolder('Waves', parent.id)
      store.changeDocumentFolders([doc.id], [a.id, b.id], 'add')
      const fresh = store.document(doc.id),
        documents = store.listDocuments()
      expect(documents.filter((d) => inDocumentFolder(store.folders(), d, parent.id))).toHaveLength(1)
      expect(inDocumentFolder(store.folders(), fresh, a.id)).toBe(true)
      expect(inDocumentFolder(store.folders(), fresh, b.id)).toBe(true)
      expect(inDocumentFolder(store.folders(), fresh, 'none')).toBe(false)
      expect(documentFolderIds({ folder_id: a.id })).toEqual([a.id])
      expect(documentFolderIds({ folder_ids: [], folder_id: a.id })).toEqual([])
      const state = { ...empty, documents, folders: store.folders() }
      const picker = renderToStaticMarkup(
        <DocumentFolderBadges folders={state.folders} doc={fresh} />,
      )
      expect(picker).toContain('Physics / Optics')
      expect(picker).toContain('Physics / Waves')
      const selector = renderToStaticMarkup(
        <FolderMultiSelect folders={state.folders} value={[a.id, b.id]} onChange={() => {}} />,
      )
      expect(selector).toContain('aria-label="分类 Physics / Optics"')
      expect(selector.match(/checked=""/g)).toHaveLength(2)
      const dialog = renderToStaticMarkup(
        <DocumentFoldersDialog
          state={state}
          documents={documents}
          onClose={() => {}}
          onDone={() => {}}
          notify={() => {}}
        />,
      )
      expect(dialog).toContain('确认添加分类')
      expect(dialog).toMatch(/当前：Physics \/ (Optics；Physics \/ Waves|Waves；Physics \/ Optics)/)
    } finally {
      store.close()
    }
  })
})

describe('MCP multi-folder proposals', () => {
  it('shows full before/after membership, requires approval, and keeps other branches and grants', async () => {
    const { store } = await fixture()
    try {
      const doc = add(store),
        a = store.createFolder('Physics', null)
      store.move(doc.id, a.id)
      const set = store.saveSet(null, 'Reading', [doc.id]),
        key = store.saveKey(null, 'AI', ['read', 'organize'], [set.id])
      const p: any = invoke(
        store,
        key.id,
        'reader_propose_organization',
        {
          operations: [
            { kind: 'create_folder', temporaryRef: 'new_hardware', name: 'Hardware', parentRef: null },
            { kind: 'add_document_folders', documentRef: doc.id, folderRefs: ['new_hardware'] },
          ],
        },
        'http://localhost',
      )
      expect(p.requiresUserApproval).toBe(true)
      expect(p.lines[1]).toContain('保留其他分类')
      expect(p.lines[1]).toContain('Physics')
      expect(p.lines[1]).toContain('Hardware')
      expect(store.document(doc.id).folder_ids).toEqual([a.id])
      store.decide(p.id, true)
      const ids = store.document(doc.id).folder_ids
      expect(ids).toHaveLength(2)
      expect(ids).toContain(a.id)
      expect(store.visibleFolders(key.id)).toHaveLength(2)
      expect(invoke(store, key.id, 'reader_list_documents', { setRef: set.id }, 'x')).toMatchObject({
        items: [{ folderRefs: ids }],
      })
      const remove: any = invoke(
        store,
        key.id,
        'reader_propose_organization',
        { operations: [{ kind: 'remove_document_folders', documentRef: doc.id, folderRefs: [a.id] }] },
        'x',
      )
      store.decide(remove.id, true)
      expect(store.document(doc.id).folder_ids).toEqual(ids.filter((id) => id !== a.id))
      const replace: any = invoke(
        store,
        key.id,
        'reader_propose_organization',
        { operations: [{ kind: 'replace_document_folders', documentRef: doc.id, folderRefs: [] }] },
        'x',
      )
      expect(replace.lines[0]).toContain('替换全部分类')
      store.decide(replace.id, true)
      expect(store.document(doc.id).folder_ids).toEqual([])
      expect(store.authorizedSets(key.id).map((s) => s.id)).toEqual([set.id])
      expect(store.folder(a.id).name).toBe('Physics')
      expect(() => store.decide(p.id, true)).toThrow()
    } finally {
      store.close()
    }
  })

  it('protects secondary memberships from unauthorized shared-folder renames and stale approvals', async () => {
    const { store } = await fixture()
    try {
      const a = add(store, 'Visible'),
        b = add(store, 'Hidden'),
        shared = store.createFolder('Shared', null),
        other = store.createFolder('Other', null)
      store.move(a.id, shared.id)
      store.move(b.id, other.id)
      store.changeDocumentFolders([b.id], [shared.id], 'add')
      const set = store.saveSet(null, 'Reading', [a.id]),
        key = store.saveKey(null, 'AI', ['read', 'organize'], [set.id])
      expect(() =>
        store.propose(key.id, [{ kind: 'rename_folder', folderRef: shared.id, name: 'Renamed' }], ''),
      ).toThrow('未授权')
      expect(() =>
        store.propose(
          key.id,
          [{ kind: 'add_document_folders', documentRef: a.id, folderRefs: [other.id] }],
          '',
        ),
      ).toThrow('可见')
      expect(() =>
        store.propose(
          key.id,
          [{ kind: 'remove_document_folders', documentRef: b.id, folderRefs: [shared.id] }],
          '',
        ),
      ).toThrow('授权')
      const p = store.propose(
        key.id,
        [{ kind: 'replace_document_folders', documentRef: a.id, folderRefs: [] }],
        '',
      )
      store.changeDocumentFolders([a.id], [other.id], 'add')
      expect(() => store.decide(p.id, true)).toThrow('修改')
      const revoked = store.propose(
        key.id,
        [{ kind: 'remove_document_folders', documentRef: a.id, folderRefs: [other.id] }],
        '',
      )
      store.saveKey(key.id, key.name, ['read'], [set.id])
      expect(() => store.decide(revoked.id, true)).toThrow('权限')
      expect(store.document(a.id).folder_ids).toHaveLength(2)
      expect(() =>
        invoke(store, key.id, 'reader_read_passage', { setRef: set.id, documentRef: b.id }, 'x'),
      ).toThrow('授权')
    } finally {
      store.close()
    }
  })

  it('revalidates target visibility at approval even when the source document remains authorized', async () => {
    const { store } = await fixture()
    try {
      const a = add(store, 'A'),
        b = add(store, 'B'),
        target = store.createFolder('Target', null)
      store.move(b.id, target.id)
      const set = store.saveSet(null, 'Reading', [a.id, b.id]),
        key = store.saveKey(null, 'AI', ['organize'], [set.id])
      const p = store.propose(
        key.id,
        [{ kind: 'add_document_folders', documentRef: a.id, folderRefs: [target.id] }],
        '',
      )
      store.saveSet(set.id, set.name, [a.id])
      expect(() => store.decide(p.id, true)).toThrow('可见')
      expect(store.document(a.id).folder_ids).toEqual([])
    } finally {
      store.close()
    }
  })
})

it('exposes multi-folder browser updates and import, with CSRF, validation and duplicate reuse', async () => {
  const s = await createApp({ dataDir: await temp(), port: 3210, queue: false }),
    http = s.app.listen(0, '127.0.0.1')
  await new Promise<void>((r) => http.once('listening', r))
  const url = `http://127.0.0.1:${(http.address() as any).port}`
  try {
    const a = s.store.createFolder('Physics', null),
      b = s.store.createFolder('Hardware', null),
      c = s.store.createFolder('Waves', a.id)
    const boot = await fetch(url + '/api/bootstrap'),
      cookie = boot.headers.get('set-cookie')!.split(';')[0],
      { csrf } = await boot.json()
    const headers = { Cookie: cookie, 'X-Reader-CSRF': csrf, 'Content-Type': 'application/octet-stream' }
    const bytes = new Uint8Array(await epub()),
      params = new URLSearchParams({ name: 'example.epub', folderIds: [a.id, b.id].join(',') })
    const upload = await fetch(url + '/api/import?' + params, { method: 'POST', headers, body: bytes })
    expect(upload.status).toBe(201)
    const { document: doc } = await upload.json()
    expect(doc.folder_ids.sort()).toEqual([a.id, b.id].sort())
    params.set('folderIds', c.id)
    const duplicate = await fetch(url + '/api/import?' + params, { method: 'POST', headers, body: bytes })
    expect(await duplicate.json()).toMatchObject({ duplicate: true, document: { id: doc.id } })
    expect(s.store.document(doc.id).folder_ids).toHaveLength(3)
    expect(s.store.jobs()).toHaveLength(1)
    const body = JSON.stringify({ documentIds: [doc.id], folderIds: [b.id], mode: 'remove' })
    expect((await fetch(url + '/api/documents/folders', { method: 'POST', body })).status).toBe(401)
    expect(
      (
        await fetch(url + '/api/documents/folders', {
          method: 'POST',
          body,
          headers: { Cookie: cookie, 'Content-Type': 'application/json' },
        })
      ).status,
    ).toBe(403)
    const auth = { ...headers, 'Content-Type': 'application/json' }
    expect(
      (await fetch(url + '/api/documents/folders', { method: 'POST', body, headers: auth })).status,
    ).toBe(200)
    expect(s.store.document(doc.id).folder_ids.sort()).toEqual([a.id, c.id].sort())
    const state = await fetch(url + '/api/state', { headers: auth })
    expect((await state.json()).documents[0].folder_ids.sort()).toEqual([a.id, c.id].sort())
    const key = s.store.saveKey(null, 'MCP', ['organize'], [])
    expect(
      (
        await fetch(url + '/api/documents/folders', {
          method: 'POST',
          body,
          headers: { ...auth, Authorization: 'Bearer ' + key.token_secret },
        })
      ).status,
    ).toBe(403)
    const invalid = JSON.stringify({ documentIds: [doc.id], folderIds: [], mode: 'add' })
    expect(
      (await fetch(url + '/api/documents/folders', { method: 'POST', body: invalid, headers: auth })).status,
    ).toBe(400)
  } finally {
    http.closeAllConnections()
    await new Promise<void>((r) => http.close(() => r()))
    await s.close()
  }
})
