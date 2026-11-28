import { describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Client, InMemoryTransport } from '@modelcontextprotocol/client'
import { canonicalizeBlockDrafts, renderBlockMarkdown } from '../src/vendor/dsh/extraction/canonicalizer.ts'
import type { StudyBlock } from '../src/vendor/dsh/study/types.ts'
import { normalizeArchive } from '../src/vendor/dsh/mineru/normalizer.ts'
import { Files, archiveLimits } from '../src/importer.ts'
import { safeExportName } from '../src/markdown-export.ts'
import { invoke, makeServer } from '../src/mcp.ts'
import { createApp } from '../src/server.ts'
import { add, fixture, temp, zip } from './helpers.ts'

/** Smallest JPEG-shaped payload; only the magic bytes matter for export sniffing. */
const jpeg = Buffer.concat([
  Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]),
  Buffer.alloc(64, 7),
  Buffer.from([0xff, 0xd9]),
])

async function mineruDocument() {
  const { root, store, files } = await fixture(),
    bytes = await zip({
      'demo_content_list_v2.json': JSON.stringify([
        [
          {
            type: 'title',
            content: { title_content: [{ type: 'text', content: 'Introduction' }] },
            bbox: [1, 2, 3, 4],
          },
          {
            type: 'image',
            content: {
              image_source: { path: 'images/fig1.jpg' },
              image_caption: [{ type: 'text', content: 'Figure 1' }],
              image_footnote: [],
            },
            bbox: [5, 6, 7, 8],
          },
          {
            type: 'paragraph',
            content: { paragraph_content: [{ type: 'text', content: 'Body text of the paper.' }] },
            bbox: [9, 10, 11, 12],
          },
        ],
      ]),
      'images/fig1.jpg': jpeg,
    }),
    archive = join(root, 'tmp', 'demo.zip')
  await writeFile(archive, bytes)
  const normalized = await normalizeArchive(archive, archiveLimits, (data) => files.asset(data)),
    doc = store.addDocument({
      filename: 'demo.pdf',
      format: 'pdf',
      hash: createHash('sha256').update(bytes).digest('hex'),
      folderId: null,
      setIds: [],
    }).document
  store.publish(doc.id, normalized)
  const set = store.saveSet(null, 'Read', [doc.id])
  return { root, store, files, doc, set, normalized }
}

describe('markdown export with images', () => {
  it('resolves MinerU v2 image_source paths into content-addressed blocks and markdown', async () => {
    const { root, files, normalized } = await mineruDocument(),
      image = normalized.blocks.find((block) => block.type === 'image')!,
      hash = image.assetPath!.slice(7)
    expect(image.assetPath).toMatch(/^sha256\/[a-f0-9]{64}$/)
    expect(normalized.markdown).toContain(`![Figure 1](${image.assetPath})`)
    expect(normalized.markdown).toContain('Figure 1')
    expect(files.root).toBe(root)
    expect(existsSync(join(files.root, 'assets', hash))).toBe(true)
  })

  it('renders captions without emitting empty image links', () => {
    const markdown = renderBlockMarkdown([
      { id: 'a', ordinal: 0, type: 'image', text: 'Figure 1', page: 1, providerPageIndex: 0, headingPath: [], assetPath: 'sha256/abc' },
      { id: 'b', ordinal: 1, type: 'image', text: 'Orphan caption', page: 1, providerPageIndex: 0, headingPath: [] },
    ] as unknown as StudyBlock[])
    expect(markdown).toContain('![Figure 1](sha256/abc)')
    expect(markdown).toContain('Orphan caption')
    expect(markdown).not.toContain('![]')
    expect(markdown).not.toContain('(sha256/)')
  })

  it('exports relative image paths and single assets over MCP while enforcing permissions', async () => {
    const { store, doc, set } = await mineruDocument(),
      key = store.saveKey(null, 'Exporter', ['read', 'export'], [set.id]),
      server = makeServer(store, key.id, 'http://localhost:3210'),
      client = new Client({ name: 'export-test', version: '1' }),
      [a, b] = InMemoryTransport.createLinkedPair()
    try {
      await server.connect(b)
      await client.connect(a)
      const names = (await client.listTools()).tools.map((tool) => tool.name)
      expect(names).toContain('reader_export_markdown')
      expect(names).toContain('reader_export_archive')
      const exportResult = await client.callTool({
        name: 'reader_export_markdown',
        arguments: { setRef: set.id, documentRef: doc.id },
      })
      const exportText = (exportResult.content as any[]).find((c) => c.type === 'text').text,
        payload = (exportResult as any).structuredContent
      // 可读文本：状态行 + 图片清单 + `---` + 原生 Markdown，不是 JSON
      expect(exportText.startsWith('[')).toBe(true)
      expect(exportText).toContain('已到末尾')
      expect(exportText).not.toContain('\\n')
      expect(exportText).toContain('image/jpeg')
      expect(exportText).toContain('assetRef=sha256/')
      const body = exportText.split('\n---\n')[1]
      expect(body).toContain('images/')
      expect(body).not.toContain('(sha256/')
      // 机器可读副本仍完整，供脚本使用
      expect(payload.data.nextOffset).toBeNull()
      expect(payload.data.assets).toHaveLength(1)
      expect(payload.data.assets[0]).toMatchObject({ mediaType: 'image/jpeg' })
      expect(payload.data.assets[0].path).toBe(`images/${payload.data.assets[0].assetRef.slice(7)}.jpg`)
      const assetResult = await client.callTool({
        name: 'reader_export_asset',
        arguments: { setRef: set.id, documentRef: doc.id, assetRef: payload.data.assets[0].assetRef },
      })
      const asset = JSON.parse((assetResult.content as any[]).find((c) => c.type === 'text').text)
      expect(asset.data.mediaType).toBe('image/jpeg')
      expect(Buffer.from(asset.data.base64, 'base64').subarray(0, 3)).toEqual(Buffer.from([0xff, 0xd8, 0xff]))
      const other = store.saveSet(null, 'Other', [])
      expect(() =>
        invoke(store, key.id, 'reader_export_markdown', { setRef: other.id, documentRef: doc.id }, ''),
      ).toThrow(/setRef|授权/)
      const plain = store.saveKey(null, 'Plain', ['read'], [set.id])
      expect(() => invoke(store, plain.id, 'reader_export_markdown', { setRef: set.id, documentRef: doc.id }, '')).toThrow(
        /权限/,
      )
      await expect(
        invoke(
          store,
          key.id,
          'reader_export_asset',
          { setRef: set.id, documentRef: doc.id, assetRef: `sha256/${'0'.repeat(64)}` },
          '',
        ),
      ).rejects.toThrow(/不存在/)
    } finally {
      await client.close()
      await server.close()
      store.close()
    }
  })

  it('paginates the rewritten export text without splitting the cursor space', async () => {
    const { store } = await fixture(),
      doc = add(store, 'Long', 'word '.repeat(900)),
      set = store.saveSet(null, 'Read', [doc.id]),
      key = store.saveKey(null, 'Exporter', ['read', 'export'], [set.id]),
      expected = store.markdown(doc.id, 0, 100000).markdown
    const first = (await invoke(
      store,
      key.id,
      'reader_export_markdown',
      { setRef: set.id, documentRef: doc.id, maxChars: 2000 },
      '',
    )) as any
    expect(first.nextOffset).toBe(2000)
    expect(first.markdown).toHaveLength(2000)
    let cursor: number | null = first.nextOffset,
      text = first.markdown,
      pages = 1
    while (cursor !== null) {
      const page: any = await invoke(
        store,
        key.id,
        'reader_export_markdown',
        { setRef: set.id, documentRef: doc.id, charOffset: cursor, maxChars: 2000 },
        '',
      )
      expect(page.charOffset).toBe(cursor)
      expect(page.assets).toEqual([])
      text += page.markdown
      cursor = page.nextOffset
      pages++
    }
    expect(pages).toBe(3)
    expect(text).toBe(expected)
    store.close()
  })

  it('serves a ZIP bundle to the browser and rejects MCP keys on the admin export route', async () => {
    const dataDir = await temp(),
      service = await createApp({ dataDir, port: 3210, queue: false }),
      http = service.app.listen(0, '127.0.0.1')
    await new Promise<void>((resolve) => http.once('listening', resolve))
    const url = `http://127.0.0.1:${(http.address() as any).port}`
    try {
      const files = new Files(dataDir)
      await files.init()
      const bytes = await zip({
          'demo_content_list_v2.json': JSON.stringify([
            [
              {
                type: 'image',
                content: { image_source: { path: 'images/fig1.jpg' }, image_caption: [{ type: 'text', content: 'Figure 1' }] },
                bbox: [1, 2, 3, 4],
              },
            ],
          ]),
          'images/fig1.jpg': jpeg,
        }),
        archive = join(dataDir, 'tmp', 'zip-demo.zip')
      await writeFile(archive, bytes)
      const normalized = await normalizeArchive(archive, archiveLimits, (data) => files.asset(data)),
        doc = service.store.addDocument({
          filename: 'zip-demo.pdf',
          format: 'pdf',
          hash: createHash('sha256').update(bytes).digest('hex'),
          folderId: null,
          setIds: [],
        }).document
      service.store.publish(doc.id, normalized)
      const bootstrap = await fetch(url + '/api/bootstrap'),
        cookie = bootstrap.headers.get('set-cookie')!.split(';')[0]
      const bundle = await fetch(`${url}/api/documents/${doc.id}/export.zip`, { headers: { Cookie: cookie } })
      expect(bundle.status).toBe(200)
      expect(bundle.headers.get('content-type')).toContain('zip')
      const body = Buffer.from(await bundle.arrayBuffer()).toString('latin1')
      expect(body).toContain('zip-demo.md')
      expect(body).toContain(`images/${normalized.blocks[0].assetPath!.slice(7)}.jpg`)
      const asset = await fetch(
        `${url}/api/documents/${doc.id}/assets/${normalized.blocks[0].assetPath!.slice(7)}`,
        { headers: { Cookie: cookie } },
      )
      expect(asset.status).toBe(200)
      expect(asset.headers.get('content-type')).toContain('image/jpeg')
      const key = service.store.saveKey(null, 'Read', ['read'], [])
      expect(
        (
          await fetch(`${url}/api/documents/${doc.id}/export.zip`, {
            headers: { Authorization: `Bearer ${key.token_secret}` },
          })
        ).status,
      ).toBe(403)
    } finally {
      http.closeAllConnections()
      await new Promise<void>((resolve) => http.close(() => resolve()))
      await service.close()
    }
  })

  it('bundles Markdown and images into a server-side ZIP over MCP', async () => {
    const { root, store, doc, set } = await mineruDocument(),
      version = store.document(doc.id).version,
      key = store.saveKey(null, 'Archiver', ['read', 'export'], [set.id]),
      first = (await invoke(
        store,
        key.id,
        'reader_export_archive',
        { setRef: set.id, documentRef: doc.id },
        '',
      )) as any,
      archiveName = `${safeExportName(first.title)}-v${version}.zip`
    expect(first.path).toBe(join(root, 'exports', archiveName))
    expect(first.assetCount).toBe(1)
    expect(first.replaced).toBe(false)
    const body = await readFile(first.path)
    expect(body.length).toBe(first.bytes)
    expect(createHash('sha256').update(body).digest('hex')).toBe(first.sha256)
    const text = body.toString('latin1')
    expect(text).toContain(`${safeExportName(first.title)}.md`)
    expect(text).toContain('images/')
    expect(await readdir(join(root, 'exports'))).toEqual([archiveName])
    const second = (await invoke(
      store,
      key.id,
      'reader_export_archive',
      { setRef: set.id, documentRef: doc.id },
      '',
    )) as any
    expect(second.replaced).toBe(true)
    expect(second.sha256).toBe(first.sha256)
    const plain = store.saveKey(null, 'PlainArchiver', ['read'], [set.id])
    expect(() =>
      invoke(store, plain.id, 'reader_export_archive', { setRef: set.id, documentRef: doc.id }, ''),
    ).toThrow(/权限/)
    store.close()
  })

  it('defaults a figure to inline delivery, and refuses a foreign asset', async () => {
    const { store, doc, set } = await mineruDocument(),
      key = store.saveKey(null, 'FigureReader', ['read'], [set.id]),
      assetRef = store.assetPaths(doc.id)[0]
    expect(assetRef).toMatch(/^sha256\/[a-f0-9]{64}$/)

    const figure = (await invoke(
      store,
      key.id,
      'reader_get_figure',
      { setRef: set.id, documentRef: doc.id, assetRef },
      '',
    )) as any
    expect(figure.file).toBe(join(store.root, 'assets', assetRef.slice(7)))
    expect(existsSync(figure.file)).toBe(true)
    expect(figure.mediaType).toBe('image/jpeg')
    expect(figure.size).toBeGreaterThan(0)
    expect(figure.caption).toContain('Figure 1')
    expect(figure.inline).toBe(true)

    const foreign = 'sha256/' + '0'.repeat(64)
    await expect(
      invoke(store, key.id, 'reader_get_figure', { setRef: set.id, documentRef: doc.id, assetRef: foreign }, ''),
    ).rejects.toThrow(/不存在/)
    store.close()
  })

  it('returns an image by default over MCP, with an explicit path-only opt-out', async () => {
    const { store, doc, set } = await mineruDocument(),
      key = store.saveKey(null, 'InlineFigureReader', ['read'], [set.id]),
      args = { setRef: set.id, documentRef: doc.id, assetRef: store.assetPaths(doc.id)[0] },
      server = makeServer(store, key.id, ''),
      client = new Client({ name: 'figure-test', version: '1' }),
      [a, b] = InMemoryTransport.createLinkedPair()
    try {
      await server.connect(b)
      await client.connect(a)
      const spec = (await client.listTools()).tools.find((tool) => tool.name === 'reader_get_figure')!
      expect((spec.inputSchema.properties!.inline as any).default).toBe(true)
      for (const input of [args, { ...args, inline: true }]) {
        const result = await client.callTool({ name: 'reader_get_figure', arguments: input })
        expect(result.isError).not.toBe(true)
        expect(result.content).toEqual([
          { type: 'image', data: jpeg.toString('base64'), mimeType: 'image/jpeg' },
          expect.objectContaining({
            type: 'text',
            text: expect.stringContaining('图像内容已随本次结果返回'),
          }),
        ])
        expect((result.structuredContent as any).data.inline).toBe(true)
      }
      const pathOnly = await client.callTool({
        name: 'reader_get_figure',
        arguments: { ...args, inline: false },
      })
      expect(pathOnly.isError).not.toBe(true)
      expect(pathOnly.content).toEqual([
        expect.objectContaining({ type: 'text', text: expect.stringContaining('file=') }),
      ])
      expect((pathOnly.structuredContent as any).data.inline).toBe(false)
    } finally {
      await client.close()
      await server.close()
      store.close()
    }
  })
})
