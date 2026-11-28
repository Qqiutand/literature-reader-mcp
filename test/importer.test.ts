import { describe, expect, it } from 'vitest'
import { PDFDocument } from 'pdf-lib'
import { Files, ImportQueue } from '../src/importer.ts'
import { Store, defaultMineru } from '../src/store.ts'
import { epub, fixture, ingest, temp, zip } from './helpers.ts'
import { normalizeEpub } from '../src/vendor/dsh/study/epub.ts'
import { archiveLimits } from '../src/importer.ts'
import { writeFile, readFile } from 'node:fs/promises'
import { join } from 'node:path'

async function until(condition: () => boolean, ms = 5000) {
  const start = Date.now()
  while (!condition()) {
    if (Date.now() - start > ms) throw new Error('Timed out')
    await new Promise((r) => setTimeout(r, 15))
  }
}
async function pdf(pages: number, seed = 0) {
  const doc = await PDFDocument.create()
  for (let i = 0; i < pages; i++) doc.addPage([600 + seed, 800])
  return Buffer.from(await doc.save())
}
describe('persistent imports', () => {
  it('parses local EPUB without calling MinerU', async () => {
    const { store, files } = await fixture(),
      d = await ingest(store, files, await epub(), 'book.epub')
    let calls = 0
    const queue = new ImportQueue(
      store,
      files,
      (async () => {
        calls++
        throw new Error('must not call')
      }) as typeof fetch,
      5,
    )
    try {
      queue.start()
      await until(() => store.document(d.id).state === 'ready')
      expect(calls).toBe(0)
      expect(store.document(d.id).title).toBe('Example EPUB')
      expect(store.outline(d.id).length).toBeGreaterThan(0)
      expect(store.blocks(d.id, 0, 20).some((b) => b.text.includes('measurable'))).toBe(true)
    } finally {
      await queue.stop()
      store.close()
    }
  })
  it('deduplicates files while adding membership to a requested set', async () => {
    const { store, files } = await fixture()
    try {
      const bytes = await epub(),
        d = await ingest(store, files, bytes, 'book.epub'),
        set = store.saveSet(null, 'Set', [])
      const r = store.addDocument({
        filename: 'renamed.epub',
        format: 'epub',
        hash: d.hash,
        folderId: null,
        setIds: [set.id],
      })
      expect(r.duplicate).toBe(true)
      expect(store.listDocuments()).toHaveLength(1)
      expect(store.jobs()).toHaveLength(1)
      expect(store.getSet(set.id).documentIds).toEqual([d.id])
    } finally {
      store.close()
    }
  })
  it('keeps at most one upstream PDF task, splitting books and preserving pages', async () => {
    const { store, files } = await fixture()
    store.setSetting('mineru', {
      ...defaultMineru,
      baseUrl: 'http://127.0.0.1:1234',
      token: 'test-token',
      pagesPerTask: 2,
    })
    const a = await ingest(store, files, await pdf(3, 1), 'a.pdf'),
      b = await ingest(store, files, await pdf(2, 2), 'b.pdf')
    let active = 0,
      max = 0,
      batches = 0
    const polls = new Map<string, number>(),
      events: string[] = []
    const archive = await zip({
      'doc_content_list.json': JSON.stringify([
        { type: 'text', text: 'Page content', page_idx: 0 },
        { type: 'text', text: 'Second page', page_idx: 1 },
      ]),
    })
    const fetcher: typeof fetch = (async (url: any, init: any) => {
      const u = new URL(String(url))
      if (u.pathname === '/api/v4/file-urls/batch') {
        active++
        max = Math.max(max, active)
        batches++
        events.push('submit-' + batches)
        return Response.json({
          code: 0,
          data: { batch_id: String(batches), file_urls: [`http://127.0.0.1:1234/upload/${batches}`] },
        })
      }
      if (u.pathname.startsWith('/upload/')) {
        expect(init.headers.Authorization).toBeUndefined()
        if (init.body) await new Response(init.body).arrayBuffer()
        return new Response('')
      }
      if (u.pathname.includes('extract-results')) {
        const id = u.pathname.split('/').at(-1)!,
          n = (polls.get(id) ?? 0) + 1
        polls.set(id, n)
        if (n === 1) return Response.json({ code: 0, data: { extract_result: [{ state: 'running' }] } })
        active--
        events.push('done-' + id)
        return Response.json({
          code: 0,
          data: { extract_result: [{ state: 'done', full_zip_url: `http://127.0.0.1:1234/result/${id}` }] },
        })
      }
      return new Response(new Uint8Array(archive))
    }) as typeof fetch
    const queue = new ImportQueue(store, files, fetcher, 5)
    try {
      queue.start()
      await until(() => store.document(a.id).state === 'ready' && store.document(b.id).state === 'ready')
      expect(max).toBe(1)
      expect(batches).toBe(3)
      expect(events).toEqual(['submit-1', 'done-1', 'submit-2', 'done-2', 'submit-3', 'done-3'])
      expect(store.blocks(a.id, 0, 20).some((b) => b.page === 3)).toBe(true)
    } finally {
      await queue.stop()
      store.close()
    }
  })
  it('resumes a saved upstream batch without resubmitting after restart', async () => {
    const { root, store, files } = await fixture()
    store.setSetting('mineru', { ...defaultMineru, baseUrl: 'http://127.0.0.1:1234', token: 't' })
    const d = await ingest(store, files, await pdf(1), 'resume.pdf')
    let submitted = 0
    const initial: typeof fetch = (async (url: any, init: any) => {
      const u = new URL(String(url))
      if (u.pathname.includes('file-urls')) {
        submitted++
        return Response.json({
          code: 0,
          data: { batch_id: 'saved', file_urls: ['http://127.0.0.1:1234/upload'] },
        })
      }
      if (u.pathname === '/upload') {
        await new Response(init.body).arrayBuffer()
        return new Response('')
      }
      return Response.json({ code: 0, data: { extract_result: [{ state: 'running' }] } })
    }) as typeof fetch
    const first = new ImportQueue(store, files, initial, 10)
    first.start()
    await until(() => store.jobs()[0].parts?.[0]?.uploaded === true)
    await first.stop()
    store.close()
    const reopened = new Store(root),
      result = await zip({ 'full.md': '# Resumed\nSaved text' })
    const resume: typeof fetch = (async (url: any) => {
      if (String(url).includes('file-urls')) {
        submitted++
        throw new Error('duplicate submit')
      }
      if (String(url).includes('extract-results'))
        return Response.json({
          code: 0,
          data: { extract_result: [{ state: 'done', full_zip_url: 'http://127.0.0.1:1234/result' }] },
        })
      return new Response(new Uint8Array(result))
    }) as typeof fetch
    const second = new ImportQueue(reopened, files, resume, 5)
    try {
      second.start()
      await until(() => reopened.document(d.id).state === 'ready')
      expect(submitted).toBe(1)
    } finally {
      await second.stop()
      reopened.close()
    }
  })
  it('pauses ambiguous submission and never retries it automatically', async () => {
    const { store, files } = await fixture()
    store.setSetting('mineru', { ...defaultMineru, token: 't' })
    await ingest(store, files, await pdf(1), 'uncertain.pdf')
    let calls = 0
    const queue = new ImportQueue(
      store,
      files,
      (async () => {
        calls++
        throw new Error('lost reply')
      }) as typeof fetch,
      5,
    )
    try {
      queue.start()
      await until(() => store.jobs()[0].state === 'paused')
      expect(calls).toBe(1)
      const job = store.jobs()[0]
      expect(() => queue.retry(job.id, false)).toThrow('不确定')
    } finally {
      await queue.stop()
      store.close()
    }
  })
  it('rejects hostile encrypted EPUBs instead of pretending to import them', async () => {
    const { store, files, root } = await fixture()
    try {
      const bytes = await zip({
          mimetype: 'application/epub+zip',
          'META-INF/encryption.xml': '<encryption/>',
          'META-INF/container.xml': '<container/>',
        }),
        path = join(root, 'bad.epub')
      await writeFile(path, bytes)
      await expect(normalizeEpub(path, archiveLimits, (b) => files.asset(b))).rejects.toThrow()
    } finally {
      store.close()
    }
  })
})
