import { createHash } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { expect, it } from 'vitest'
import { PDFDocument } from 'pdf-lib'
import { ZipFile } from 'yazl'
import { createApp } from '../src/server.ts'
import { canonicalizeBlockDrafts } from '../src/vendor/dsh/extraction/canonicalizer.ts'
import { temp } from './helpers.ts'

// Valid 1x1 PNG bytes
const TINY_PNG = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360f8cf0000000500015d2d8e4f0000000049454e44ae426082',
  'hex',
)

async function makePdfBytes(): Promise<Buffer> {
  const pdf = await PDFDocument.create()
  const page = pdf.addPage([200, 280])
  page.drawText('Optics Cover', { x: 24, y: 200, size: 16 })
  return Buffer.from(await pdf.save())
}

async function makeEpubBytes(withCover: boolean): Promise<Buffer> {
  const zip = new ZipFile()
  zip.addBuffer(
    Buffer.from(
      `<?xml version="1.0"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`,
    ),
    'META-INF/container.xml',
  )
  zip.addBuffer(
    Buffer.from(
      `<?xml version="1.0"?>
<package version="3.0" xmlns="http://www.idpf.org/2007/opf">
  <manifest>
    ${withCover ? '<item id="img-cover" href="images/cover.png" media-type="image/png" properties="cover-image"/>' : ''}
  </manifest>
</package>`,
    ),
    'OEBPS/content.opf',
  )
  if (withCover) zip.addBuffer(TINY_PNG, 'OEBPS/images/cover.png')
  zip.end()
  const chunks: Buffer[] = []
  for await (const chunk of zip.outputStream) chunks.push(Buffer.from(chunk))
  return Buffer.concat(chunks)
}

it('extracts and caches real PDF and EPUB cover thumbnails and falls back cleanly with 404', async () => {
  const dataDir = await temp()
  const service = await createApp({ dataDir, port: 3210, queue: false })
  const http = service.app.listen(0, '127.0.0.1')
  await new Promise<void>((r) => http.once('listening', r))
  const url = `http://127.0.0.1:${(http.address() as any).port}`

  try {
    const boot = await fetch(url + '/api/bootstrap')
    const cookie = boot.headers.get('set-cookie')!.split(';')[0]
    const headers = { Cookie: cookie }

    const pdfBytes = await makePdfBytes()
    const pdfHash = createHash('sha256').update(pdfBytes).digest('hex')
    await writeFile(service.files.original(pdfHash), pdfBytes)
    const pdfDoc = service.store.addDocument({ filename: 'optics.pdf', format: 'pdf', hash: pdfHash, setIds: [] })
      .document

    const epubBytes = await makeEpubBytes(true)
    const epubHash = createHash('sha256').update(epubBytes).digest('hex')
    await writeFile(service.files.original(epubHash), epubBytes)
    const epubDoc = service.store.addDocument({ filename: 'book.epub', format: 'epub', hash: epubHash, setIds: [] })
      .document

    const noCoverBytes = await makeEpubBytes(false)
    const noCoverHash = createHash('sha256').update(noCoverBytes).digest('hex')
    await writeFile(service.files.original(noCoverHash), noCoverBytes)
    const noCoverDoc = service.store.addDocument({
      filename: 'plain.epub',
      format: 'epub',
      hash: noCoverHash,
      setIds: [],
    }).document

    // 1. PDF cover rendered via pdftoppm and cached
    const pdfRes = await fetch(`${url}/api/documents/${pdfDoc.id}/cover`, { headers })
    expect(pdfRes.status).toBe(200)
    expect(pdfRes.headers.get('content-type')).toContain('image/jpeg')
    const pdfCoverBuf = Buffer.from(await pdfRes.arrayBuffer())
    expect(pdfCoverBuf[0]).toBe(0xff)
    expect(pdfCoverBuf[1]).toBe(0xd8)

    // Second request hits disk cache cleanly
    const pdfRes2 = await fetch(`${url}/api/documents/${pdfDoc.id}/cover`, { headers })
    expect(pdfRes2.status).toBe(200)

    // 2. EPUB embedded cover extracted
    const epubRes = await fetch(`${url}/api/documents/${epubDoc.id}/cover`, { headers })
    expect(epubRes.status).toBe(200)
    expect(epubRes.headers.get('content-type')).toContain('image/png')
    expect(Buffer.from(await epubRes.arrayBuffer())).toEqual(TINY_PNG)

    // 3. Coverless EPUB returns 404 cleanly so UI keeps clothbound spine
    const missRes = await fetch(`${url}/api/documents/${noCoverDoc.id}/cover`, { headers })
    expect(missRes.status).toBe(404)

    // 4. Settings API returns & persists Zotero MCP port/storage and service port
    const bootJson = await (await fetch(url + '/api/bootstrap', { headers })).json()
    const writeHeaders = {
      ...headers,
      'Content-Type': 'application/json',
      'X-Reader-CSRF': bootJson.csrf,
    }
    const initSettings = await (await fetch(url + '/api/settings', { headers })).json()
    expect(initSettings.zotero.port).toBe(23120)
    expect(initSettings.service.currentPort).toBe(3210)

    const saveZotero = await fetch(url + '/api/settings', {
      method: 'PUT',
      headers: writeHeaders,
      body: JSON.stringify({ zotero: { port: 23199, storageDir: '/tmp/zotero-storage' } }),
    })
    expect(saveZotero.status).toBe(200)

    const savePort = await fetch(url + '/api/settings', {
      method: 'PUT',
      headers: writeHeaders,
      body: JSON.stringify({ service: { port: 4321 } }),
    })
    expect(savePort.status).toBe(200)

    const nextSettings = await (await fetch(url + '/api/settings', { headers })).json()
    expect(nextSettings.zotero.port).toBe(23199)
    expect(nextSettings.zotero.storageDir).toBe('/tmp/zotero-storage')
    expect(nextSettings.service.configuredPort).toBe(4321)

    const zoteroStatus = await (await fetch(url + '/api/zotero/status', { headers })).json()
    expect(zoteroStatus.mcpEndpoint).toBe('http://127.0.0.1:23199/mcp')

    // 5. /api/state supports ETag + 304 Not Modified, and hash-versioned /file sets immutable cache
    const stateRes1 = await fetch(url + '/api/state', { headers })
    expect(stateRes1.status).toBe(200)
    const etag = stateRes1.headers.get('etag')
    expect(etag).toBeTruthy()
    const stateRes2 = await fetch(url + '/api/state', {
      headers: { ...headers, 'If-None-Match': etag! },
    })
    expect(stateRes2.status).toBe(304)

    const fileImmutableRes = await fetch(
      `${url}/api/documents/${pdfDoc.id}/file?h=${pdfHash.slice(0, 12)}`,
      { headers },
    )
    expect(fileImmutableRes.status).toBe(200)
    expect(fileImmutableRes.headers.get('cache-control')).toContain('immutable')

    // 6. GET /api/search queries full-library SQLite FTS5 blocks with page and ordinal metadata
    service.store.publish(
      pdfDoc.id,
      canonicalizeBlockDrafts([
        {
          type: 'paragraph',
          page: 17,
          providerPageIndex: 16,
          text: 'Theorem 3.4 (Parseval Identity) establishes isometric energy preservation in Hilbert space.',
        },
      ]),
    )
    const searchRes = await fetch(`${url}/api/search?q=Parseval+Hilbert`, { headers })
    expect(searchRes.status).toBe(200)
    const searchJson = await searchRes.json()
    expect(searchJson.results).toHaveLength(1)
    expect(searchJson.results[0].documentRef).toBe(pdfDoc.id)
    expect(searchJson.results[0].page).toBe(17)
    expect(searchJson.results[0].text).toContain('Parseval Identity')
  } finally {
    http.closeAllConnections()
    await new Promise<void>((r) => http.close(() => r()))
    await service.close()
  }
})
