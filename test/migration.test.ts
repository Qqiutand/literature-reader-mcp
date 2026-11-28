import { describe, it, expect } from 'vitest'
import { mkdir, readFile, writeFile, access } from 'node:fs/promises'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { migrateDsh } from '../src/migrate-dsh.ts'
import { Store } from '../src/store.ts'
import { temp, epub } from './helpers.ts'
import { canonicalizeBlockDrafts } from '../src/vendor/dsh/extraction/canonicalizer.ts'

async function sourceFixture() {
  const root = await temp()
  await mkdir(join(root, 'storages'))
  await mkdir(join(root, 'study-reader/blobs/sha256'), { recursive: true })
  async function blob(bytes: Buffer | string) {
    const hash = createHash('sha256').update(bytes).digest('hex')
    await writeFile(join(root, 'study-reader/blobs/sha256', hash), bytes)
    return 'sha256/' + hash
  }
  const normalized = canonicalizeBlockDrafts([
    { type: 'paragraph', page: 1, providerPageIndex: 0, text: 'Probability from existing extraction.' },
  ])
  const originalBlob = await blob(await epub())
  const revision = {
    ...normalized,
    id: 'old-rev',
    sourceId: 'old-doc',
    format: 'epub',
    originalBlob,
    blockCount: 1,
    blocksBlob: await blob(JSON.stringify(normalized.blocks[0]) + '\n'),
    markdownBlob: await blob(normalized.markdown),
  }
  const data = JSON.stringify({
    tables: {
      sources: {
        one: {
          id: 'old-doc',
          title: 'Original title',
          displayTitle: 'My title',
          format: 'epub',
          originalFileName: 'example.epub',
          currentRevisionId: 'old-rev',
          createdAt: 1,
          authors: ['Author'],
        },
      },
      revisions: { 'old-rev': revision },
      management_folders: { f: { id: 'old-folder', kind: 'library', name: 'Probability' } },
      management_source_locations: { l: { sourceId: 'old-doc', folderId: 'old-folder' } },
      external_access: {
        active: {
          id: 'old-key',
          label: 'Reader',
          readingSets: [{ setRef: 'old-set', label: 'Reading', sourceIds: ['old-doc'] }],
        },
      },
    },
  })
  const sourceFile = join(root, 'storages/study_reader.json')
  await writeFile(sourceFile, data)
  return { root, data, sourceFile }
}
describe('DSH offline migration', () => {
  it('copies originals, extraction, categories and sets without keys or source changes and is repeatable', async () => {
    const source = await sourceFixture(),
      target = await temp()
    const preview = await migrateDsh({ dshHome: source.root, dataDir: target, dryRun: true })
    expect(preview.documents).toBe(1)
    await expect(access(join(target, 'library.sqlite'))).rejects.toThrow()
    const report = await migrateDsh({ dshHome: source.root, dataDir: target })
    expect(report.imported).toBe(1)
    const again = await migrateDsh({ dshHome: source.root, dataDir: target })
    expect(again.reused).toBe(1)
    const store = new Store(target)
    try {
      expect(store.listDocuments()).toHaveLength(1)
      expect(store.listDocuments()[0]).toMatchObject({ title: 'My title', authors: 'Author', state: 'ready' })
      expect(store.sets()).toHaveLength(1)
      expect(store.folders()).toHaveLength(1)
      expect(store.keys()).toHaveLength(0)
      expect(store.search(store.sets()[0].documentIds, 'Probability', 10, 0).results).toHaveLength(1)
      expect(store.jobs().every((j) => j.state === 'ready')).toBe(true)
      expect(await readFile(source.sourceFile, 'utf8')).toBe(source.data)
    } finally {
      store.close()
    }
  })
})
