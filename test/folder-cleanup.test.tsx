import { expect, it } from 'vitest'
import { Client, InMemoryTransport } from '@modelcontextprotocol/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { invoke, makeServer } from '../src/mcp.ts'
import { folderCleanupSchema, libraryFolders, proposeFolderCleanup } from '../src/folder-cleanup.ts'
import { keySchema } from '../src/types.ts'
import { createApp } from '../src/server.ts'
import { Approvals } from '../web/Management.tsx'
import { empty, permissionLabels } from '../web/api.ts'
import { add, fixture, temp } from './helpers.ts'

const cleanup = (...ids: string[]) => ({
  operations: ids.map((folderRef) => ({ kind: 'delete_empty_folder' as const, folderRef })),
})

it('executes the batch only through an authenticated browser decision with CSRF, not a bearer token', async () => {
  const service = await createApp({ dataDir: await temp(), port: 3210, queue: false })
  const http = service.app.listen(0, '127.0.0.1')
  await new Promise<void>((resolve) => http.once('listening', resolve))
  const url = `http://127.0.0.1:${(http.address() as any).port}`
  try {
    const folder = service.store.createFolder('Empty test folder', null),
      key = service.store.saveKey(null, 'Cleanup', ['manage_library_folders'], []),
      plan = proposeFolderCleanup(service.store, key.id, cleanup(folder.id)),
      endpoint = `${url}/api/proposals/${plan.id}/decision`,
      body = JSON.stringify({ approve: true })
    expect((await fetch(endpoint, { method: 'POST', body })).status).toBe(401)
    const bootstrap = await fetch(url + '/api/bootstrap')
    const headers = {
      'Content-Type': 'application/json',
      Cookie: bootstrap.headers.get('set-cookie')!.split(';')[0],
      'X-Reader-CSRF': (await bootstrap.json()).csrf,
    }
    expect(
      (await fetch(endpoint, { method: 'POST', headers: { ...headers, 'X-Reader-CSRF': '' }, body })).status,
    ).toBe(403)
    expect(
      (
        await fetch(endpoint, {
          method: 'POST',
          headers: { ...headers, Authorization: 'Bearer ' + key.token_secret },
          body,
        })
      ).status,
    ).toBe(403)
    expect(service.store.proposal(plan.id).status).toBe('pending')
    expect(service.store.folder(folder.id)).toBeDefined()
    const approved = await fetch(endpoint, { method: 'POST', headers, body })
    expect(approved.status).toBe(200)
    expect((await approved.json()).status).toBe('executed')
    expect(service.store.folders()).toHaveLength(0)
    expect(service.store.all("SELECT id FROM audit WHERE action='delete_empty_folder'")).toHaveLength(1)
    expect((await fetch(endpoint, { method: 'POST', headers, body })).status).toBe(409)
  } finally {
    http.closeAllConnections()
    await new Promise<void>((resolve) => http.close(() => resolve()))
    await service.close()
  }
})

it('lists all folder metadata with deduplicated subtree counts but does not widen ordinary key/document scope', async () => {
  const { store } = await fixture()
  try {
    const parent = store.createFolder('Private subject', null),
      child = store.createFolder('Nested', parent.id),
      vacant = store.createFolder('Empty', null),
      secret = add(store, 'UNAUTHORIZED TITLE'),
      other = add(store, 'ANOTHER TITLE')
    store.changeDocumentFolders([secret.id], [parent.id, child.id], 'add')
    store.changeDocumentFolders([other.id], [child.id], 'add')
    const key = store.saveKey(null, 'Cleanup', ['manage_library_folders', 'organize', 'read'], [])
    const before = store.key(key.id),
      rows = libraryFolders(store, key.id)
    expect(rows.find((f) => f.folderRef === parent.id)).toMatchObject({
      directDocumentCount: 1,
      documentCount: 2,
      childFolderCount: 1,
      canDeleteEmpty: false,
    })
    expect(rows.find((f) => f.folderRef === vacant.id)).toMatchObject({
      documentCount: 0,
      childFolderCount: 0,
      canDeleteEmpty: true,
    })
    expect(rows.find((f) => f.folderRef === child.id)?.path).toBe('Private subject / Nested')
    expect(JSON.stringify(rows)).not.toMatch(/UNAUTHORIZED TITLE|ANOTHER TITLE|token_secret|documentRef/)
    expect(store.visibleFolders(key.id)).toEqual([])
    expect(store.accessible(key.id).size).toBe(0)
    expect(() => store.authorizeDocument(key.id, secret.id)).toThrow(/授权范围/)
    const page: any = invoke(
      store,
      key.id,
      'reader_list_library_folders',
      { limit: 1 },
      'http://localhost:3210',
    )
    expect(page).toMatchObject({ total: 3, nextOffset: 1 })
    expect(page.items).toHaveLength(1)
    expect(store.key(key.id)).toEqual(before)
    const ordinary = store.saveKey(null, 'Old organizer', ['organize'], [])
    expect(() => libraryFolders(store, ordinary.id)).toThrow(/权限/)
    expect(() => invoke(store, ordinary.id, 'reader_propose_folder_cleanup', cleanup(vacant.id), '')).toThrow(
      /权限/,
    )
  } finally {
    store.close()
  }
})

it('requires approval of an explicit child-first batch, preserves all assets/grants and supports status/archive', async () => {
  const { store } = await fixture()
  try {
    const parent = store.createFolder('Old', null),
      child = store.createFolder('Empty child', parent.id),
      doc = add(store),
      set = store.saveSet(null, 'Keep', [doc.id]),
      key = store.saveKey(null, 'Cleanup', ['manage_library_folders'], [set.id]),
      before = store.key(key.id)
    const plan: any = invoke(
      store,
      key.id,
      'reader_propose_folder_cleanup',
      cleanup(child.id, parent.id),
      'http://localhost:3210',
    )
    expect(plan.requiresUserApproval).toBe(true)
    expect(plan.approvalUrl).toContain('/?view=approvals&plan=')
    expect(plan.lines).toHaveLength(2)
    expect(plan.lines[0]).toContain('Old / Empty child')
    expect(store.folders()).toHaveLength(2)
    const markup = renderToStaticMarkup(
      <Approvals state={{ ...empty, proposals: [plan] }} refresh={() => {}} notify={() => {}} />,
    )
    expect(markup).toContain('空目录清理')
    expect(markup).toContain('Old / Empty child')
    expect(markup).toContain('确认执行以上 2 项操作')
    expect(store.decide(plan.id, true).status).toBe('executed')
    expect(store.folders()).toHaveLength(0)
    expect(store.document(doc.id).title).toBe(doc.title)
    expect(store.getSet(set.id).documentIds).toEqual([doc.id])
    expect(store.key(key.id)).toEqual(before)
    expect(store.all("SELECT id FROM audit WHERE action='delete_empty_folder'")).toHaveLength(2)
    expect(
      invoke(store, key.id, 'reader_get_folder_cleanup_status', { proposalRef: plan.id }, ''),
    ).toMatchObject({ status: 'executed' })
    expect(store.archiveProposal(plan.id, true).archivedAt).toBeTypeOf('number')
    expect(() => store.decide(plan.id, true)).toThrow(/已处理/)
  } finally {
    store.close()
  }
})

it('rejects nonempty, retained and legacy memberships, implicit recursion, wrong order, duplicates and forged flags', async () => {
  const { store } = await fixture()
  try {
    const root = store.createFolder('Root', null),
      leaf = store.createFolder('Leaf', root.id),
      key = store.saveKey(null, 'Cleanup', ['manage_library_folders'], []),
      doc = add(store)
    expect(() => proposeFolderCleanup(store, key.id, cleanup(root.id))).toThrow(/子分类/)
    expect(() => proposeFolderCleanup(store, key.id, cleanup(root.id, leaf.id))).toThrow(/子分类/)
    expect(() => proposeFolderCleanup(store, key.id, cleanup(leaf.id, leaf.id))).toThrow(/重复/)
    expect(folderCleanupSchema.safeParse({ ...cleanup(leaf.id), confirmed: true }).success).toBe(false)
    expect(
      folderCleanupSchema.safeParse({ operations: [{ ...cleanup(leaf.id).operations[0], force: true }] })
        .success,
    ).toBe(false)
    expect(folderCleanupSchema.safeParse(cleanup()).success).toBe(false)
    store.changeDocumentFolders([doc.id], [leaf.id], 'add')
    expect(() => proposeFolderCleanup(store, key.id, cleanup(leaf.id))).toThrow(/关联文献/)
    store.removeDocument(doc.id)
    expect(libraryFolders(store, key.id).find((f) => f.folderRef === leaf.id)?.documentCount).toBe(1)
    expect(() => proposeFolderCleanup(store, key.id, cleanup(leaf.id))).toThrow(/关联文献/)
    store.run('DELETE FROM document_folders WHERE document_id=?', doc.id)
    expect(() => proposeFolderCleanup(store, key.id, cleanup(leaf.id))).toThrow(/关联文献/)
    expect(store.proposals()).toHaveLength(0)
  } finally {
    store.close()
  }
})

it('rechecks empty state and undeclared children at approval and leaves the entire batch pending on failure', async () => {
  const { store } = await fixture()
  try {
    const a = store.createFolder('A', null),
      b = store.createFolder('B', null),
      key = store.saveKey(null, 'Cleanup', ['manage_library_folders'], []),
      doc = add(store)
    const plan = proposeFolderCleanup(store, key.id, cleanup(a.id, b.id))
    store.changeDocumentFolders([doc.id], [b.id], 'add')
    expect(() => store.decide(plan.id, true)).toThrow()
    expect(store.folder(a.id)).toBeDefined()
    expect(store.folder(b.id)).toBeDefined()
    expect(store.proposal(plan.id).status).toBe('pending')
    expect(store.all("SELECT id FROM audit WHERE action='delete_empty_folder'")).toHaveLength(0)
    store.decide(plan.id, false)
    const childPlan = proposeFolderCleanup(store, key.id, cleanup(a.id))
    store.createFolder('New child', a.id)
    expect(() => store.decide(childPlan.id, true)).toThrow(/分类结构已变化/)
    expect(store.folder(a.id)).toBeDefined()
  } finally {
    store.close()
  }
})

it.each(['permission', 'revoked', 'expired', 'renamed'] as const)(
  'rejects an approved plan after %s changes',
  async (change) => {
    const { store } = await fixture()
    try {
      const folder = store.createFolder('Empty', null),
        key = store.saveKey(null, 'Cleanup', ['manage_library_folders'], []),
        plan = proposeFolderCleanup(store, key.id, cleanup(folder.id))
      if (change === 'permission') store.saveKey(key.id, key.name, ['organize'], [])
      if (change === 'revoked') store.run('UPDATE keys SET revoked=1 WHERE id=?', key.id)
      if (change === 'expired')
        store.run(
          'UPDATE proposals SET data=? WHERE id=?',
          JSON.stringify({ ...plan, expiresAt: 0 }),
          plan.id,
        )
      if (change === 'renamed') store.renameFolder(folder.id, 'Changed')
      expect(() => store.decide(plan.id, true)).toThrow()
      expect(store.folder(folder.id)).toBeDefined()
      expect(store.proposal(plan.id).status).toBe('pending')
      expect(store.decide(plan.id, false).status).toBe('rejected')
      expect(store.folder(folder.id)).toBeDefined()
    } finally {
      store.close()
    }
  },
)

it('rolls back earlier deletions and audit records when a later SQL operation fails', async () => {
  const { store } = await fixture()
  try {
    const a = store.createFolder('A', null),
      b = store.createFolder('B', null),
      key = store.saveKey(null, 'Cleanup', ['manage_library_folders'], []),
      plan = proposeFolderCleanup(store, key.id, cleanup(a.id, b.id))
    store.db.exec(
      "CREATE TRIGGER fail_cleanup BEFORE DELETE ON folders WHEN OLD.name='B' BEGIN SELECT RAISE(ABORT,'injected test failure'); END;",
    )
    expect(() => store.decide(plan.id, true)).toThrow(/injected/)
    expect(store.folders()).toHaveLength(2)
    expect(store.proposal(plan.id).status).toBe('pending')
    expect(store.all("SELECT id FROM audit WHERE action='delete_empty_folder'")).toHaveLength(0)
  } finally {
    store.close()
  }
})

it('discovers only the three cleanup tools without read permission and rejects cross-key status and direct approval', async () => {
  const { store } = await fixture()
  const key = store.saveKey(null, 'Cleanup', ['manage_library_folders'], []),
    other = store.saveKey(null, 'Other', ['manage_library_folders'], []),
    folder = store.createFolder('Empty', null),
    server = makeServer(store, key.id, 'http://localhost:3210'),
    client = new Client({ name: 'cleanup-test', version: '1' }),
    [a, b] = InMemoryTransport.createLinkedPair()
  try {
    expect(
      keySchema.safeParse({ name: 'Cleanup', permissions: ['manage_library_folders'], setIds: [] }).success,
    ).toBe(true)
    expect(permissionLabels.manage_library_folders).toContain('需确认')
    await server.connect(b)
    await client.connect(a)
    const tools = (await client.listTools()).tools
    expect(tools.map((t) => t.name).sort()).toEqual([
      'reader_get_folder_cleanup_status',
      'reader_list_library_folders',
      'reader_propose_folder_cleanup',
    ])
    const listed: any = await client.callTool({ name: 'reader_list_library_folders', arguments: {} })
    expect(JSON.stringify(listed)).not.toContain(key.token_secret)
    const result: any = await client.callTool({
      name: 'reader_propose_folder_cleanup',
      arguments: cleanup(folder.id),
    })
    expect(result.isError).not.toBe(true)
    const payload = JSON.parse(result.content.find((c: any) => c.type === 'text').text)
    expect(payload.data.requiresUserApproval).toBe(true)
    expect(store.folder(folder.id)).toBeDefined()
    expect(() =>
      invoke(store, other.id, 'reader_get_folder_cleanup_status', { proposalRef: payload.data.id }, ''),
    ).toThrow(/无法查看/)
    const forged: any = await client.callTool({
      name: 'reader_propose_folder_cleanup',
      arguments: { ...cleanup(folder.id), confirmed: true },
    })
    expect(forged.isError).toBe(true)
    await expect(client.callTool({ name: 'reader_read_passage', arguments: {} })).rejects.toThrow(/not found/)
    store.saveKey(key.id, key.name, [], [])
    const revoked: any = await client.callTool({ name: 'reader_list_library_folders', arguments: {} })
    expect(revoked.isError).toBe(true)
    expect(store.folder(folder.id)).toBeDefined()
  } finally {
    await client.close()
    await server.close()
    store.close()
  }
})
