import { afterEach, describe, expect, it } from 'vitest'
import { writeFile, mkdir, symlink } from 'node:fs/promises'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { fixture, temp } from './helpers.ts'
import { ImportQueue } from '../src/importer.ts'
import { ZoteroSync, type Source } from '../src/zotero-sync.ts'
import { defaultMineru, type Store } from '../src/store.ts'

const stores: Store[] = []
afterEach(() => {
  stores.splice(0).forEach((s) => s.close())
})
async function setup() {
  const f = await fixture()
  stores.push(f.store)
  const storage = await temp(),
    path = join(storage, 'paper.pdf')
  await writeFile(path, '%PDF-1.4\nfixture one')
  const source: Source = {
    collections: [
      { key: 'AREAS', name: '基础学科', parent: null },
      { key: 'OPTICS', name: '统计学习', parent: 'AREAS' },
    ],
    items: [
      {
        key: 'PAPER',
        title: 'Paper title',
        authors: 'Author',
        collections: ['OPTICS'],
        files: [{ key: 'FILE', name: 'paper.pdf', path, type: 'application/pdf' }],
      },
    ],
  }
  f.store.setSetting('mineru', { ...defaultMineru, token: 'test-only-never-contact-cloud' })
  const queue = new ImportQueue(f.store, f.files)
  const sync = new ZoteroSync(f.store, f.files, queue, async () => structuredClone(source), storage)
  const run = async () => sync.sync((await sync.preview()).previewId, true)
  return { ...f, storage, path, source, sync, run }
}

describe('Zotero incremental import', () => {
  it('previews without writes and imports once, preserving an unrelated book and taxonomy', async () => {
    const f = await setup()
    const original = f.store.createFolder('01-数学 (Mathematics)', null)
    const p = await f.sync.preview()
    expect(p.summary.newFiles).toBe(1)
    expect(f.store.folders()).toEqual([original])
    expect(f.store.listDocuments()).toHaveLength(0)
    const first = await f.sync.sync(p.previewId, true)
    expect(first.received).toBe(1)
    const doc = f.store.listDocuments()[0]
    expect(doc.title).toBe('Paper title')
    expect(f.store.jobs()).toHaveLength(1)
    const second = await f.run()
    expect(second.received).toBe(0)
    expect(second.reused).toBe(1)
    expect(f.store.jobs()).toHaveLength(1)
    expect(f.store.listDocuments()[0]).toEqual(doc)
    expect(f.store.folder(original.id)).toEqual(original)
    expect(f.store.getSet(second.setRef).documentIds).toEqual([doc.id])
  })

  it('syncs renaming, reparenting and membership changes without parsing or removing manual categories', async () => {
    const f = await setup()
    await f.run()
    const doc = f.store.listDocuments()[0]
    const manual = f.store.createFolder('手动项目', null)
    f.store.changeDocumentFolders([doc.id], [manual.id], 'add')
    f.source.collections[1].name = '概率模型'
    f.source.collections[1].parent = null
    f.source.items[0].title = 'Updated title'
    f.source.items[0].authors = 'Updated Author'
    f.source.items[0].collections = ['AREAS']
    await f.run()
    const updated = f.store.document(doc.id)
    expect(updated.title).toBe('Updated title')
    expect(updated.authors).toBe('Updated Author')
    expect(updated.folder_ids).toContain(manual.id)
    const state = f.sync.state()
    expect(updated.folder_ids).toContain(state.collections.AREAS.id)
    expect(updated.folder_ids).not.toContain(state.collections.OPTICS.id)
    expect(f.store.folder(state.collections.OPTICS.id).parent_id).toBe(state.rootId)
    expect(f.store.jobs()).toHaveLength(1)
  })

  it('preserves old bytes and document IDs when a source attachment changes', async () => {
    const f = await setup()
    await f.run()
    const old = f.store.listDocuments()[0]
    await writeFile(f.path, '%PDF-1.4\nfixture updated')
    const report = await f.run()
    expect(report.received).toBe(1)
    expect(report.previousVersions).toHaveLength(1)
    expect(report.previousVersions[0].previousDocumentRef).toBe(old.id)
    expect(f.store.document(old.id).hash).toBe(old.hash)
    expect(f.store.listDocuments()).toHaveLength(2)
    expect(f.store.jobs()).toHaveLength(2)
  })

  it('reports deleted source items and retains documents and booklist references', async () => {
    const f = await setup()
    const first = await f.run()
    const doc = f.store.listDocuments()[0]
    f.source.items = []
    const report = await f.run()
    expect(report.sourceMissing).toEqual(['PAPER'])
    expect(f.store.document(doc.id)).toEqual(doc)
    expect(f.store.getSet(first.setRef).documentIds).toContain(doc.id)
  })

  it('does not adopt a matching original-library file or modify its memberships', async () => {
    const f = await setup()
    const hash = createHash('sha256').update('%PDF-1.4\nfixture one').digest('hex')
    const book = f.store.addDocument({ filename: 'my-book.pdf', hash, format: 'pdf', setIds: [] }).document
    const preview = await f.sync.preview()
    expect(preview.summary.newFiles).toBe(0)
    expect(preview.issues[0].reason).toContain('其他来源')
    await f.sync.sync(preview.previewId, false)
    expect(f.store.document(book.id)).toEqual(book)
    expect(Object.keys(f.sync.state().files)).toHaveLength(0)
  })

  it('keeps multi-collection and duplicate-item references while parsing identical content once', async () => {
    const f = await setup()
    f.source.items.push({ ...structuredClone(f.source.items[0]), key: 'SECOND', collections: ['AREAS'] })
    await f.run()
    expect(f.store.listDocuments()).toHaveLength(1)
    expect(f.store.listDocuments()[0].folder_ids).toHaveLength(2)
    expect(Object.keys(f.sync.state().links)).toHaveLength(2)
    expect((await f.run()).received).toBe(0)
  })

  it('rejects changed and expired previews, and requires cloud consent before mutation', async () => {
    const f = await setup()
    let p = await f.sync.preview()
    await expect(f.sync.sync(p.previewId, false)).rejects.toThrow('确认')
    expect(f.store.folders()).toHaveLength(0)
    f.source.items[0].title = 'Edited during preview'
    await expect(f.sync.sync(p.previewId, true)).rejects.toThrow('重新预览')
    expect(f.store.folders()).toHaveLength(0)
    p = await f.sync.preview()
    await expect(f.sync.sync('unknown-preview', true)).rejects.toThrow('重新预览')
    await f.sync.sync(p.previewId, true)
    await expect(f.sync.sync(p.previewId, true)).rejects.toThrow('重新预览')
  })

  it('reports unsupported, missing and escaping files while accepting extensionless PDFs', async () => {
    const f = await setup(),
      outside = await temp()
    await writeFile(join(outside, 'private.pdf'), '%PDF-1.4\nprivate')
    await symlink(join(outside, 'private.pdf'), join(f.storage, 'escape.pdf'))
    f.source.items[0].files = [
      { key: 'CAJ', name: 'thesis.caj', path: join(f.storage, 'thesis.caj') },
      { key: 'LOST', name: 'lost.pdf', path: join(f.storage, 'missing.pdf') },
      { key: 'ESCAPE', name: 'escape.pdf', path: join(f.storage, 'escape.pdf') },
      { key: 'VALID', name: 'without-extension', path: f.path, type: 'application/pdf' },
    ]
    const p = await f.sync.preview()
    expect(p.summary.newFiles).toBe(1)
    expect(p.issues.map((i) => i.reason).join(' ')).toContain('格式暂不支持')
    expect(p.issues.map((i) => i.reason).join(' ')).toContain('缺失')
    expect(p.issues.map((i) => i.reason).join(' ')).toContain('之外')
    await f.sync.sync(p.previewId, true)
    expect(f.store.listDocuments()[0].filename).toBe('without-extension.pdf')
  })

  it('recovers ownership and does not parse again after service recreation', async () => {
    const f = await setup()
    await f.run()
    const sync = new ZoteroSync(
      f.store,
      f.files,
      new ImportQueue(f.store, f.files),
      async () => f.source,
      f.storage,
    )
    const p = await sync.preview()
    expect(p.summary.newFiles).toBe(0)
    await sync.sync(p.previewId, true)
    expect(f.store.jobs()).toHaveLength(1)
  })

  it('refuses to take over a preexisting folder with the import root name', async () => {
    const f = await setup()
    const original = f.store.createFolder('Zotero 文献', null)
    const p = await f.sync.preview()
    await expect(f.sync.sync(p.previewId, true)).rejects.toThrow('不能自动接管')
    expect(f.store.folder(original.id)).toEqual(original)
    expect(f.store.listDocuments()).toHaveLength(0)
  })

  it('adopts the mirrored category when a Zotero collection key changes', async () => {
    const f = await setup()
    await f.run()
    const before = f.sync.state(),
      optics = before.collections.OPTICS.id,
      folderCount = f.store.folders().length
    // Zotero repaired the collection key; the state keeps the old key and the folder stays.
    f.source.collections[1].key = 'OPTICS_FIXED'
    const report = await f.run()
    expect(report.received).toBe(0)
    expect(f.sync.state().collections.OPTICS_FIXED.id).toBe(optics)
    expect(f.store.folders()).toHaveLength(folderCount)
    expect(f.store.folder(optics).name).toBe('统计学习')
  })

  it('refuses to adopt a manual same-name category and names the conflict', async () => {
    const f = await setup()
    await f.run()
    const root = f.sync.state().rootId!
    f.store.createFolder('手动分类', root)
    f.source.collections.push({ key: 'MANUAL', name: '手动分类', parent: null })
    const p = await f.sync.preview()
    await expect(f.sync.sync(p.previewId, true)).rejects.toThrow('同名')
    expect(f.store.folders().filter((x) => x.name === '手动分类')).toHaveLength(1)
  })
})
