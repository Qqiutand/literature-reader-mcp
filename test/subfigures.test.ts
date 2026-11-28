import { describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Client, InMemoryTransport } from '@modelcontextprotocol/client'
import { archiveLimits } from '../src/importer.ts'
import { makeServer } from '../src/mcp.ts'
import { normalizeArchive } from '../src/vendor/dsh/mineru/normalizer.ts'
import { fixture, zip } from './helpers.ts'

type Sample = {
  pdfPage: number
  figure: string
  firstOrdinal: number
  blocks: { type: string; content: { image_source?: { path: string } } }[]
}

// Exact MinerU JSON excerpts; image bytes are synthetic, not copies of textbook artwork.
const { pages: samples } = JSON.parse(
  readFileSync(new URL('./fixtures/fourier-optics-subfigures.json', import.meta.url), 'utf8'),
) as { pages: Sample[] }

const textOf = (result: { content: unknown }) =>
  (result.content as { type: string; text?: string }[])
    .filter((block) => block.type === 'text')
    .map((block) => block.text)
    .join('\n')

describe('textbook subfigures through MinerU, storage and MCP', () => {
  it.each(samples)('exposes every Figure $figure subfigure on PDF p.$pdfPage', async (sample) => {
    const { root, store, files } = await fixture()
    let server: ReturnType<typeof makeServer> | undefined
    let client: Client | undefined
    try {
      const pages: Sample['blocks'][] = Array.from({ length: sample.pdfPage }, () => [])
      pages[sample.pdfPage - 1] = sample.blocks
      const entries: Record<string, string | Buffer> = {
        'sample_content_list_v2.json': JSON.stringify(pages),
      }
      const expected = new Map<string, Buffer>()
      const images = sample.blocks.filter((block) => block.type === 'image')
      images.forEach((image, index) => {
        const bytes = Buffer.concat([
          Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
          Buffer.alloc(16, index + 1),
          Buffer.from([0xff, 0xd9]),
        ])
        entries[image.content.image_source!.path] = bytes
        expected.set(`sha256/${createHash('sha256').update(bytes).digest('hex')}`, bytes)
      })
      const archive = join(root, 'tmp', 'subfigures.zip')
      await writeFile(archive, await zip(entries))
      const normalized = await normalizeArchive(archive, archiveLimits, (bytes) => files.asset(bytes))
      const imageBlocks = normalized.blocks.filter((block) => block.type === 'image')
      expect(imageBlocks.map((block) => block.assetPath)).toEqual([...expected.keys()])
      expect(imageBlocks.filter((block) => block.text === '')).toHaveLength(images.length - 1)
      const doc = store.addDocument({
        filename: `fourier-optics-figure-${sample.figure}.pdf`,
        format: 'pdf',
        hash: normalized.sha256,
        folderId: null,
        setIds: [],
      }).document
      store.publish(doc.id, normalized)
      const set = store.saveSet(null, 'Subfigure regression', [doc.id])
      const key = store.saveKey(null, 'SubfigureReader', ['read'], [set.id])
      server = makeServer(store, key.id, '')
      client = new Client({ name: 'subfigure-test', version: '1' })
      const [a, b] = InMemoryTransport.createLinkedPair()
      await server.connect(b)
      await client.connect(a)
      const scope = { setRef: set.id, documentRef: doc.id }
      const passage = await client.callTool({
        name: 'reader_read_passage',
        arguments: { ...scope, startOrdinal: imageBlocks[0].ordinal },
      })
      expect(passage.isError).not.toBe(true)
      const text = textOf(passage)
      const refs = [...text.matchAll(/assetRef=(sha256\/[a-f0-9]{64})/g)].map((match) => match[1])
      expect(refs).toEqual([...expected.keys()])
      expect(text.match(/\[图\] \(无图题\)/g)).toHaveLength(images.length - 1)
      expect(text).toContain(`[p.${sample.pdfPage}]`)
      expect(text).toContain(`FIGURE ${sample.figure}`)
      for (const assetRef of refs) {
        for (const options of [{}, { inline: true }, { inline: false }]) {
          const result = await client.callTool({
            name: 'reader_get_figure',
            arguments: { ...scope, assetRef, ...options },
          })
          expect(result.isError).not.toBe(true)
          const content = result.content as any[]
          const data = (result.structuredContent as any).data
          expect(data.assetRef).toBe(assetRef)
          expect(data.page).toBe(sample.pdfPage)
          if (options.inline === false) {
            expect(data.inline).toBe(false)
            expect(content.map((block) => block.type)).toEqual(['text'])
            expect(textOf(result)).toContain('用 view_image 或 read 打开')
          } else {
            expect(data.inline).toBe(true)
            expect(content.map((block) => block.type)).toEqual(['image', 'text'])
            expect(content[0].mimeType).toBe('image/jpeg')
            expect(Buffer.from(content[0].data, 'base64')).toEqual(expected.get(assetRef))
            expect(textOf(result)).toContain('图像内容已随本次结果返回')
            expect(textOf(result)).not.toMatch(/view_image|用 .*read.*打开/)
          }
        }
      }
    } finally {
      await client?.close()
      await server?.close()
      store.close()
      await rm(root, { recursive: true, force: true })
    }
  })
})
