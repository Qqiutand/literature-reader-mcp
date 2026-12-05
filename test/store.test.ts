import { afterEach, describe, expect, it } from 'vitest'
import { add, fixture } from './helpers.ts'
import { invoke } from '../src/mcp.ts'
import { Store } from '../src/store.ts'
import { canonicalizeBlockDrafts } from '../src/vendor/dsh/extraction/canonicalizer.ts'
const opened: Store[] = []
afterEach(() => {
  opened.splice(0).forEach((s) => s.close())
})
async function setup() {
  const f = await fixture()
  opened.push(f.store)
  const a = add(f.store, 'Visible'),
    b = add(f.store, 'Hidden', 'Secret material outside scope.')
  const set = f.store.saveSet(null, 'Reading', [a.id]),
    other = f.store.saveSet(null, 'Private', [b.id])
  const key = f.store.saveKey(null, 'Reader', ['read'], [set.id])
  return { ...f, a, b, set, other, key }
}
describe('independent library and permissions', () => {
  it('shares sets between keys without duplicating documents or rotating tokens', async () => {
    const { store, a, set, key } = await setup()
    const second = store.saveKey(null, 'Other', ['read'], [set.id])
    store.saveSet(set.id, 'Renamed', [a.id])
    expect(store.key(key.id).token_secret).toBe(key.token_secret)
    expect(store.authorizedSets(second.id)[0].name).toBe('Renamed')
    expect(store.listDocuments()).toHaveLength(2)
  })
  it('reauthorizes every read and cannot leak search results from other sets', async () => {
    const { store, b, set, key } = await setup()
    expect(() =>
      invoke(store, key.id, 'reader_read_passage', { setRef: set.id, documentRef: b.id }, 'http://localhost'),
    ).toThrow()
    const result = invoke(
      store,
      key.id,
      'reader_search_passages',
      { setRef: set.id, query: 'Secret' },
      'http://localhost',
    ) as any
    expect(result.results).toHaveLength(0)
    store.saveSet(set.id, 'Reading', [])
    expect(
      (invoke(store, key.id, 'reader_list_documents', { setRef: set.id }, 'x') as any).items,
    ).toHaveLength(0)
  })
  it('enforces each write permission and optimistic versions', async () => {
    const { store, a, set, key } = await setup()
    expect(() =>
      invoke(
        store,
        key.id,
        'reader_rename_document',
        { setRef: set.id, documentRef: a.id, title: 'New', expectedVersion: a.version },
        'x',
      ),
    ).toThrow()
    store.saveKey(key.id, key.name, ['read', 'rename', 'summary'], [set.id])
    const changed = invoke(
      store,
      key.id,
      'reader_rename_document',
      { setRef: set.id, documentRef: a.id, title: 'New', expectedVersion: a.version },
      'x',
    ) as any
    expect(changed.title).toBe('New')
    expect(() => store.saveSummary(a.id, 'Summary', a.version, key.id, 'ai')).toThrow('修改')
    const summarized = store.saveSummary(a.id, 'AI summary', changed.version, key.id, 'ai')
    expect(summarized.summary?.source).toBe('ai')
    const outline = invoke(
      store,
      key.id,
      'reader_get_outline',
      { setRef: set.id, documentRef: a.id },
      'x',
    ) as any
    expect(outline.summary.text).toBe('AI summary')
    expect(outline.summaryIsSourceText).toBe(false)
  })
  it('reads long paragraphs using a lossless continuation cursor', async () => {
    const { store } = await setup()
    const d = add(store, 'Long', 'x'.repeat(50000))
    let startOrdinal = 1,
      charOffset = 0,
      total = ''
    for (let i = 0; i < 15; i++) {
      const r = store.read(d.id, startOrdinal, charOffset, 6000)
      total += r.blocks.map((b) => b.text).join('')
      if (!r.next) break
      ;({ startOrdinal, charOffset } = r.next)
    }
    expect(total).toBe('x'.repeat(50000))
  })
  it('has no call count budget', async () => {
    const { store, a, set, key } = await setup()
    for (let i = 0; i < 120; i++)
      expect(
        (invoke(store, key.id, 'reader_read_passage', { setRef: set.id, documentRef: a.id }, 'x') as any)
          .blocks.length,
      ).toBeGreaterThan(0)
  })
  it('revocation invalidates an already known key and refs', async () => {
    const { store, key } = await setup()
    store.run('UPDATE keys SET revoked=1 WHERE id=?', key.id)
    expect(() => store.authenticate(key.token_secret)).toThrow()
    expect(() => invoke(store, key.id, 'reader_list_sets', {}, 'x')).toThrow()
  })
})
describe('human-approved organization', () => {
  it('persists reversible archives without changing the plan outcome or documents', async () => {
    const { store, root, a, set, key } = await setup()
    store.saveKey(key.id, key.name, ['organize'], [set.id])
    const p = store.propose(key.id, [{ kind: 'move_document', documentRef: a.id, folderRef: null }], '')
    expect(() => store.archiveProposal(p.id, true)).toThrow('先确认或拒绝')
    store.decide(p.id, true)
    const before = store.document(a.id)
    const archived = store.archiveProposal(p.id, true)
    expect(archived.archivedAt).toBeGreaterThan(0)
    expect(store.archiveProposal(p.id, true).archivedAt).toBe(archived.archivedAt)
    const reopened = new Store(root)
    try {
      expect(reopened.proposal(p.id).archivedAt).toBe(archived.archivedAt)
    } finally {
      reopened.close()
    }
    expect(
      (invoke(store, key.id, 'reader_get_organization_status', { proposalRef: p.id }, 'x') as any).status,
    ).toBe('executed')
    const restored = store.archiveProposal(p.id, false)
    expect(restored.archivedAt).toBeUndefined()
    expect(restored.status).toBe('executed')
    expect(restored.lines).toEqual(p.lines)
    expect(store.document(a.id)).toEqual(before)
    expect(() => store.decide(p.id, true)).toThrow('已处理')
    const rejected = store.propose(
      key.id,
      [{ kind: 'move_document', documentRef: a.id, folderRef: null }],
      '',
    )
    store.decide(rejected.id, false)
    expect(store.archiveProposal(rejected.id, true).status).toBe('rejected')
  })
  it('does not mutate until approved and preserves set membership', async () => {
    const { store, a, set, key } = await setup()
    store.saveKey(key.id, key.name, ['read', 'organize'], [set.id])
    const p = store.propose(
      key.id,
      [
        { kind: 'create_folder', temporaryRef: 'new_probability', name: 'Probability', parentRef: null },
        { kind: 'move_document', documentRef: a.id, folderRef: 'new_probability' },
      ],
      '整理',
    )
    expect(store.folders()).toHaveLength(0)
    expect(store.document(a.id).folder_id).toBeNull()
    expect(p.lines).toHaveLength(2)
    expect(p.lines[1]).toContain('Visible')
    expect(() => invoke(store, key.id, 'reader_approve_organization', { proposalRef: p.id }, 'x')).toThrow()
    const result = store.decide(p.id, true)
    expect(result.status).toBe('executed')
    expect(store.folderPath(store.document(a.id).folder_id)).toBe('Probability')
    expect(store.getSet(set.id).documentIds).toEqual([a.id])
    expect(() => store.decide(p.id, true)).toThrow()
  })
  it('rejects forged confirmation flags in proposal schema', async () => {
    const { store, set, key } = await setup()
    store.saveKey(key.id, key.name, ['organize'], [set.id])
    expect(() =>
      invoke(
        store,
        key.id,
        'reader_propose_organization',
        { operations: [{ kind: 'create_folder', temporaryRef: 'new_a', name: 'A' }], confirmed: true },
        'x',
      ),
    ).toThrow()
  })
  it('rejects stale plans and revoked permission at approval', async () => {
    const { store, a, set, key } = await setup()
    store.saveKey(key.id, key.name, ['organize'], [set.id])
    const p = store.propose(key.id, [{ kind: 'move_document', documentRef: a.id, folderRef: null }], '')
    store.rename(a.id, 'Changed', a.version, 'browser')
    expect(() => store.decide(p.id, true)).toThrow('修改')
    const p2 = store.propose(key.id, [{ kind: 'move_document', documentRef: a.id, folderRef: null }], '')
    store.saveKey(key.id, key.name, ['read'], [set.id])
    expect(() => store.decide(p2.id, true)).toThrow('权限')
  })
  it('rejects access changes and hidden documents in shared folder renames', async () => {
    const { store, a, b, set, key } = await setup()
    const f = store.createFolder('Shared', null)
    store.move(a.id, f.id)
    store.move(b.id, f.id)
    store.saveKey(key.id, key.name, ['organize'], [set.id])
    expect(() =>
      store.propose(key.id, [{ kind: 'rename_folder', folderRef: f.id, name: 'New' }], ''),
    ).toThrow('未授权')
    const p = store.propose(key.id, [{ kind: 'move_document', documentRef: a.id, folderRef: null }], '')
    store.saveSet(set.id, set.name, [])
    expect(() => store.decide(p.id, true)).toThrow('授权')
  })
  it('rolls back the full batch when an operation conflicts', async () => {
    const { store, a, set, key } = await setup()
    store.saveKey(key.id, key.name, ['organize'], [set.id])
    const p = store.propose(
      key.id,
      [
        { kind: 'create_folder', temporaryRef: 'new_a', name: 'Same', parentRef: null },
        { kind: 'create_folder', temporaryRef: 'new_b', name: 'Same', parentRef: null },
        { kind: 'move_document', documentRef: a.id, folderRef: 'new_a' },
      ],
      '',
    )
    expect(() => store.decide(p.id, true)).toThrow()
    expect(store.folders()).toHaveLength(0)
    expect(store.document(a.id).folder_id).toBeNull()
    expect(store.proposal(p.id).status).toBe('pending')
  })
  it('rejecting a plan leaves data untouched', async () => {
    const { store, set, key } = await setup()
    store.saveKey(key.id, key.name, ['organize'], [set.id])
    const p = store.propose(
      key.id,
      [{ kind: 'create_folder', temporaryRef: 'new_a', name: 'A', parentRef: null }],
      '',
    )
    store.decide(p.id, false)
    expect(store.folders()).toHaveLength(0)
  })
})

describe('page lookup', () => {
  it('finds the first block at or after a page so structured content can open at a known page', async () => {
    const { store } = await fixture()
    opened.push(store)
    const doc = store.addDocument({
      filename: 'paged.pdf',
      format: 'pdf',
      hash: 'b'.repeat(64),
      folderId: null,
      setIds: [],
    }).document
    store.publish(
      doc.id,
      canonicalizeBlockDrafts([
        { type: 'paragraph', page: 1, providerPageIndex: 0, text: 'first' },
        { type: 'paragraph', page: 2, providerPageIndex: 1, text: 'second' },
        { type: 'paragraph', page: 3, providerPageIndex: 2, text: 'third' },
        { type: 'paragraph', page: 3, providerPageIndex: 2, text: 'third continued' },
      ]),
    )
    const blocks = store.blocks(doc.id, 0, 10)
    expect(blocks.map((b) => b.page)).toEqual([1, 2, 3, 3])
    expect(store.ordinalAtPage(doc.id, 1)).toBe(blocks[0].ordinal)
    expect(store.ordinalAtPage(doc.id, 2)).toBe(blocks[1].ordinal)
    expect(store.ordinalAtPage(doc.id, 3)).toBe(blocks[2].ordinal)
    expect(store.ordinalAtPage(doc.id, 99)).toBe(0)
  })
  it('supports backward pagination with prev cursor and readBefore', async () => {
    const { store } = await fixture()
    opened.push(store)
    const doc = store.addDocument({
      filename: 'backward.pdf',
      format: 'pdf',
      hash: 'e'.repeat(64),
      folderId: null,
      setIds: [],
    }).document
    store.publish(
      doc.id,
      canonicalizeBlockDrafts([
        { type: 'paragraph', page: 1, providerPageIndex: 0, text: 'aaaa' },
        { type: 'paragraph', page: 2, providerPageIndex: 1, text: 'bbbb' },
        { type: 'paragraph', page: 3, providerPageIndex: 2, text: 'cccc' },
        { type: 'paragraph', page: 4, providerPageIndex: 3, text: 'dddd' },
      ]),
    )
    const startAtZero = store.read(doc.id, 0, 0, 100)
    expect(startAtZero.prev).toBeNull()

    const fromPage4 = store.read(doc.id, 3, 0, 100)
    expect(fromPage4.blocks.map((b) => b.ordinal)).toEqual([3])
    expect(fromPage4.prev).toBe(3)

    const prev1 = store.readBefore(doc.id, fromPage4.prev!, 8)
    expect(prev1.blocks.map((b) => b.ordinal)).toEqual([1, 2])
    expect(prev1.prev).toBe(1)

    const prev2 = store.readBefore(doc.id, prev1.prev!, 8)
    expect(prev2.blocks.map((b) => b.ordinal)).toEqual([0])
    expect(prev2.prev).toBeNull()
  })
})
