import { describe, expect, it } from 'vitest'
import { Client, InMemoryTransport, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { makeServer } from '../src/mcp.ts'
import { createApp } from '../src/server.ts'
import { add, fixture, temp } from './helpers.ts'

describe('real MCP transport', () => {
  it('discovers and validates multi-folder operations over the real MCP schema', async () => {
    const { store } = await fixture()
    const doc = add(store),
      folder = store.createFolder('Original', null)
    store.move(doc.id, folder.id)
    const set = store.saveSet(null, 'Read', [doc.id]),
      key = store.saveKey(null, 'Organizer', ['read', 'organize'], [set.id])
    const server = makeServer(store, key.id, 'http://localhost:3210'),
      client = new Client({ name: 'multifolder-test', version: '1' }),
      [a, b] = InMemoryTransport.createLinkedPair()
    try {
      await server.connect(b)
      await client.connect(a)
      const tools = (await client.listTools()).tools
      expect(
        JSON.stringify(tools.find((t) => t.name === 'reader_propose_organization')?.inputSchema),
      ).toContain('add_document_folders')
      expect(tools.some((t) => /approve|execute/.test(t.name))).toBe(false)
      const operations = [
        { kind: 'create_folder', temporaryRef: 'new_cross_branch', name: 'Cross branch', parentRef: null },
        { kind: 'add_document_folders', documentRef: doc.id, folderRefs: ['new_cross_branch'] },
      ]
      const result = await client.callTool({ name: 'reader_propose_organization', arguments: { operations } })
      expect(result.isError).not.toBe(true)
      const payload = JSON.parse((result.content as any[]).find((c) => c.type === 'text').text)
      expect(payload.data.requiresUserApproval).toBe(true)
      expect(store.document(doc.id).folder_ids).toEqual([folder.id])
      store.decide(payload.data.id, true)
      const docs = await client.callTool({ name: 'reader_list_documents', arguments: { setRef: set.id } })
      expect(
        JSON.parse((docs.content as any[]).find((c) => c.type === 'text').text).data.items[0].folderRefs,
      ).toHaveLength(2)
      const forged = await client.callTool({
        name: 'reader_propose_organization',
        arguments: { operations, confirmed: true },
      })
      expect(forged.isError).toBe(true)
    } finally {
      await client.close()
      await server.close()
      store.close()
    }
  })
  it('discovers only permitted tools and validates args with defaults', async () => {
    const { store } = await fixture()
    const doc = add(store),
      set = store.saveSet(null, 'Read', [doc.id]),
      key = store.saveKey(null, 'Read', ['read'], [set.id])
    const server = makeServer(store, key.id, 'http://localhost:3210'),
      client = new Client({ name: 'test', version: '1' }),
      [a, b] = InMemoryTransport.createLinkedPair()
    try {
      await server.connect(b)
      await client.connect(a)
      expect((await client.listTools()).tools).toHaveLength(8)
      const result = await client.callTool({ name: 'reader_list_documents', arguments: { setRef: set.id } })
      expect(result.isError).not.toBe(true)
      expect(JSON.stringify(result)).toContain(doc.title)
      expect(JSON.stringify(result)).not.toContain(key.token_secret)
      const r = await client.callTool({
        name: 'reader_get_outline',
        arguments: { setRef: set.id, documentRef: doc.id, unexpected: true },
      })
      expect(r.isError).toBe(true)
    } finally {
      await client.close()
      await server.close()
      store.close()
    }
  })
  it('connects via HTTP Bearer and rechecks revocation on subsequent requests', async () => {
    const service = await createApp({ dataDir: await temp(), port: 3210, queue: false }),
      http = service.app.listen(0, '127.0.0.1')
    await new Promise<void>((r) => http.once('listening', r))
    const address = http.address() as any,
      url = `http://127.0.0.1:${address.port}`,
      key = service.store.saveKey(null, 'Read', ['read'], []),
      client = new Client({ name: 'http-test', version: '1' })
    try {
      await client.connect(
        new StreamableHTTPClientTransport(new URL(url + '/mcp'), {
          requestInit: { headers: { Authorization: `Bearer ${key.token_secret}` } },
        }),
      )
      const result = await client.callTool({ name: 'reader_list_sets', arguments: {} })
      expect(result.isError).not.toBe(true)
      service.store.run('UPDATE keys SET revoked=1 WHERE id=?', key.id)
      const denied = await fetch(url + '/mcp', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${key.token_secret}`,
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 9, method: 'tools/list' }),
      })
      expect(denied.status).toBe(401)
    } finally {
      await client.close()
      http.closeAllConnections()
      await new Promise<void>((r) => http.close(() => r()))
      await service.close()
    }
  })
  it('rejects cross-origin management, CSRF, Bearer-to-admin and OAuth login', async () => {
    const s = await createApp({ dataDir: await temp(), port: 3210, queue: false }),
      http = s.app.listen(0, '127.0.0.1')
    await new Promise<void>((r) => http.once('listening', r))
    const url = `http://127.0.0.1:${(http.address() as any).port}`
    try {
      expect(
        (await fetch(url + '/api/bootstrap', { headers: { Origin: 'https://evil.example' } })).status,
      ).toBe(403)
      expect((await fetch(url + '/api/bootstrap', { headers: { Authorization: 'Bearer x' } })).status).toBe(
        403,
      )
      const boot = await fetch(url + '/api/bootstrap'),
        cookie = boot.headers.get('set-cookie')!.split(';')[0],
        data = await boot.json()
      expect(
        (
          await fetch(url + '/api/folders', {
            method: 'POST',
            headers: { Cookie: cookie, 'Content-Type': 'application/json' },
            body: '{"name":"No","parentId":null}',
          })
        ).status,
      ).toBe(403)
      const ok = await fetch(url + '/api/folders', {
        method: 'POST',
        headers: { Cookie: cookie, 'Content-Type': 'application/json', 'X-Reader-CSRF': data.csrf },
        body: '{"name":"Yes","parentId":null}',
      })
      expect(ok.ok).toBe(true)
      expect((await fetch(url + '/mcp', { method: 'POST' })).status).toBe(401)
    } finally {
      http.closeAllConnections()
      await new Promise<void>((r) => http.close(() => r()))
      await s.close()
    }
  })

  it('sends readable prose, not a JSON envelope, for reading tools', async () => {
    const { store } = await fixture()
    const doc = add(store),
      set = store.saveSet(null, 'Read', [doc.id]),
      key = store.saveKey(null, 'Read', ['read'], [set.id])
    const server = makeServer(store, key.id, 'http://localhost:3210'),
      client = new Client({ name: 'text-test', version: '1' }),
      [a, b] = InMemoryTransport.createLinkedPair()
    try {
      await server.connect(b)
      await client.connect(a)
      const result = await client.callTool({
        name: 'reader_read_passage',
        arguments: { setRef: set.id, documentRef: doc.id },
      })
      const text = (result.content as any[]).find((c) => c.type === 'text').text
      expect(result.isError).not.toBe(true)
      expect(text.startsWith('{')).toBe(false)
      expect(text).toContain('Introduction')
      expect(text).toContain('Probability and random variables.')
      expect(text).not.toContain('providerPageIndex')
      expect(text).not.toContain('bbox')
      expect((result as any).structuredContent.data.blocks).toHaveLength(2)
    } finally {
      await client.close()
      await server.close()
      store.close()
    }
  })
})
