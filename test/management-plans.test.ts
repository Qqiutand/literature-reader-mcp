import { it, expect } from 'vitest'
import { readFile, writeFile } from 'node:fs/promises'
import { fixture, add } from './helpers.ts'
import { invoke, makeServer } from '../src/mcp.ts'
import { proposeManagement } from '../src/management-plans.ts'
import { Client, InMemoryTransport } from '@modelcontextprotocol/client'

it('requires approval for set changes, validates scope and never grants a new root set automatically', async () => {
  const { store } = await fixture()
  try {
    const a = add(store, 'A'),
      b = add(store, 'B'),
      secret = add(store, 'Private')
    const set = store.saveSet(null, 'Source', [a.id, b.id]),
      target = store.saveSet(null, 'Target', [a.id])
    const key = store.saveKey(null, 'Manager', ['read', 'manage_sets'], [set.id, target.id])
    expect(() =>
      proposeManagement(store, key.id, 'sets', {
        operations: [{ kind: 'change_set_members', setRef: target.id, addDocumentRefs: [secret.id] }],
      }),
    ).toThrow()
    const p = proposeManagement(store, key.id, 'sets', {
      operations: [
        {
          kind: 'change_set_members',
          setRef: target.id,
          addDocumentRefs: [b.id],
          removeDocumentRefs: [a.id],
        },
      ],
    })
    expect(p.lines[0]).toContain('《B》')
    expect(store.getSet(target.id).documentIds).toEqual([a.id])
    store.decide(p.id, true)
    expect(store.getSet(target.id).documentIds).toEqual([b.id])
    expect(() => store.decide(p.id, true)).toThrow()
    const create = proposeManagement(store, key.id, 'sets', {
      operations: [{ kind: 'create_set', name: 'New', documentRefs: [a.id] }],
    })
    store.decide(create.id, true)
    const fresh = store.sets().find((s) => s.name === 'New')!
    expect(fresh).toBeDefined()
    expect(() => store.resolveSet(key.id, fresh.id)).toThrow()
    expect(store.key(key.id).token_secret).toBe(key.token_secret)
    const stale = proposeManagement(store, key.id, 'sets', {
      operations: [{ kind: 'rename_set', setRef: set.id, name: 'Updated' }],
    })
    store.saveSet(set.id, 'User changed name', [a.id, b.id])
    expect(() => store.decide(stale.id, true)).toThrow(/变化/)
    const revoked = proposeManagement(store, key.id, 'sets', {
      operations: [{ kind: 'delete_set', setRef: set.id }],
    })
    store.saveKey(key.id, key.name, ['read'], key.setIds)
    expect(() => store.decide(revoked.id, true)).toThrow()
    expect(store.getSet(set.id)).toBeDefined()
  } finally {
    store.close()
  }
})

it('proposes full notes and attachments, preserves originals and detects stale edits', async () => {
  const { store, files } = await fixture()
  try {
    const a = add(store, 'Parent'),
      b = add(store, 'Supplement'),
      hidden = add(store, 'Private')
    const bytes = Buffer.from('example original')
    await writeFile(files.original(b.hash), bytes)
    const set = store.saveSet(null, 'Read', [a.id, b.id])
    const key = store.saveKey(null, 'Manager', ['read', 'manage_attachments'], [set.id])
    expect(() =>
      proposeManagement(store, key.id, 'attachments', {
        operations: [{ kind: 'attach_document', documentRef: a.id, sourceDocumentRef: hidden.id }],
      }),
    ).toThrow()
    const p = proposeManagement(store, key.id, 'attachments', {
      operations: [
        { kind: 'add_note', documentRef: a.id, name: 'notes.md', text: 'A full note with $x^2$.' },
        { kind: 'attach_document', documentRef: a.id, sourceDocumentRef: b.id },
      ],
    })
    expect(p.lines.join('\n')).toContain('A full note with $x^2$.')
    expect(store.attachments(a.id)).toHaveLength(0)
    store.decide(p.id, true)
    expect(store.attachments(a.id)).toHaveLength(2)
    const note = store.attachments(a.id).find((att) => att.name === 'notes.md')!
    expect(store.readAttachment(a.id, note.id, 0, 24000).text).toContain('AI 生成笔记')
    const linked = store.attachments(a.id).find((att) => att.parsed_document_id === b.id)!
    expect(linked.size).toBe(bytes.length)
    expect(await readFile(files.original(b.hash))).toEqual(bytes)
    const edit = proposeManagement(store, key.id, 'attachments', {
      operations: [{ kind: 'replace_note', documentRef: a.id, attachmentRef: note.id, text: 'new text' }],
    })
    store.decide(edit.id, true)
    expect(store.readAttachment(a.id, note.id, 0, 24000).text).toContain('new text')
    const stale = proposeManagement(store, key.id, 'attachments', {
      operations: [
        { kind: 'rename_attachment', documentRef: a.id, attachmentRef: note.id, name: 'renamed.md' },
      ],
    })
    store.run('UPDATE attachments SET name=? WHERE id=?', 'user renamed.md', note.id)
    expect(() => store.decide(stale.id, true)).toThrow(/变化/)
    const remove = proposeManagement(store, key.id, 'attachments', {
      operations: [{ kind: 'detach_attachment', documentRef: a.id, attachmentRef: linked.id }],
    })
    store.decide(remove.id, true)
    expect(() => store.attachment(a.id, linked.id)).toThrow()
    expect(await readFile(files.original(b.hash))).toEqual(bytes)
    expect(() =>
      invoke(
        store,
        key.id,
        'reader_propose_attachment_management',
        { operations: [{ kind: 'add_note', documentRef: a.id, name: 'x.md', text: 'x' }], confirmed: true },
        'x',
      ),
    ).toThrow()
  } finally {
    store.close()
  }
})

it('discovers separate management tools without an execution or approval tool, and rechecks revocation', async () => {
  const { store } = await fixture()
  const key = store.saveKey(null, 'Manage', ['read', 'manage_sets', 'manage_attachments'], [])
  const server = makeServer(store, key.id, 'http://localhost:3210'),
    client = new Client({ name: 'test', version: '1' })
  const [a, b] = InMemoryTransport.createLinkedPair()
  try {
    await server.connect(b)
    await client.connect(a)
    const tools = (await client.listTools()).tools
    expect(tools).toHaveLength(13)
    expect(tools.map((t) => t.name)).toContain('reader_propose_set_management')
    expect(tools.map((t) => t.name)).toContain('reader_propose_attachment_management')
    expect(tools.some((t) => /approve|execute/.test(t.name))).toBe(false)
    store.saveKey(key.id, key.name, ['read'], [])
    const result = await client.callTool({
      name: 'reader_propose_set_management',
      arguments: { operations: [{ kind: 'create_set', name: 'X', documentRefs: [] }] },
    })
    expect(result.isError).toBe(true)
    expect(store.sets()).toHaveLength(0)
  } finally {
    await client.close()
    await server.close()
    store.close()
  }
})
