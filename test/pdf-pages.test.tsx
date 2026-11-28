import { createHash } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { PDFDocument } from 'pdf-lib'
import { createApp } from '../src/server.ts'
import { PdfStreamViewer, canEmbedNativePdf, getSlidingPageWindow } from '../web/PdfStreamViewer.tsx'
import { temp } from './helpers.ts'

async function makeMultiPagePdf(pages = 6): Promise<Buffer> {
  const pdf = await PDFDocument.create()
  for (let i = 1; i <= pages; i += 1) {
    const page = pdf.addPage([200, 280])
    page.drawText(`Page ${i}`, { x: 24, y: 200, size: 16 })
  }
  return Buffer.from(await pdf.save())
}

describe('sliding-window streaming PDF reader', () => {
  it('inspects pdf-meta, backfills page_count, and renders/caches individual pages on demand', async () => {
    const dataDir = await temp()
    const service = await createApp({ dataDir, port: 3210, queue: false })
    const http = service.app.listen(0, '127.0.0.1')
    await new Promise<void>((r) => http.once('listening', r))
    const url = `http://127.0.0.1:${(http.address() as any).port}`

    try {
      const boot = await fetch(url + '/api/bootstrap')
      const cookie = boot.headers.get('set-cookie')!.split(';')[0]
      const headers = { Cookie: cookie }

      const bytes = await makeMultiPagePdf(6)
      const hash = createHash('sha256').update(bytes).digest('hex')
      await writeFile(service.files.original(hash), bytes)
      const doc = service.store.addDocument({
        filename: 'stream-test.pdf',
        format: 'pdf',
        hash,
        setIds: [],
      }).document
      expect(doc.page_count).toBeNull()

      const metaRes = await fetch(`${url}/api/documents/${doc.id}/pdf-meta?h=${hash.slice(0, 12)}`, {
        headers,
      })
      expect(metaRes.status).toBe(200)
      expect(metaRes.headers.get('cache-control')).toContain('immutable')
      const meta = await metaRes.json()
      expect(meta.pageCount).toBe(6)
      expect(meta.aspectRatio).toBeCloseTo(200 / 280, 2)
      expect(service.store.document(doc.id).page_count).toBe(6)

      const p1Res = await fetch(`${url}/api/documents/${doc.id}/pages/1?h=${hash.slice(0, 12)}`, {
        headers,
      })
      expect(p1Res.status).toBe(200)
      expect(p1Res.headers.get('content-type')).toContain('image/jpeg')
      expect(p1Res.headers.get('cache-control')).toContain('immutable')
      const p1Buf = Buffer.from(await p1Res.arrayBuffer())
      expect(p1Buf[0]).toBe(0xff)
      expect(p1Buf[1]).toBe(0xd8)

      const p5Res = await fetch(`${url}/api/documents/${doc.id}/pages/5?h=${hash.slice(0, 12)}`, {
        headers,
      })
      expect(p5Res.status).toBe(200)
      const p5Buf = Buffer.from(await p5Res.arrayBuffer())
      expect(p5Buf[0]).toBe(0xff)
      expect(p5Buf[1]).toBe(0xd8)

      // Repeat request hits disk cache cleanly
      const p5Cached = await fetch(`${url}/api/documents/${doc.id}/pages/5?h=${hash.slice(0, 12)}`, {
        headers,
      })
      expect(p5Cached.status).toBe(200)
      expect(Buffer.from(await p5Cached.arrayBuffer())).toEqual(p5Buf)

      // Out-of-range page cleanly returns 404
      const missRes = await fetch(`${url}/api/documents/${doc.id}/pages/99`, { headers })
      expect(missRes.status).toBe(404)
    } finally {
      http.closeAllConnections()
      await new Promise<void>((r) => http.close(() => r()))
      await service.close()
    }
  })

  it('detects mobile/non-PDF browsers and computes [p - 2, p + 10] sliding windows', () => {
    expect(
      canEmbedNativePdf(
        'Mozilla/5.0 (Linux; Android 14; Pixel Tablet) AppleWebKit/537.36 Chrome/131.0.0.0 EdgA/131.0.0.0',
        true,
      ),
    ).toBe(false)
    expect(
      canEmbedNativePdf(
        'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36',
        false,
      ),
    ).toBe(false)
    expect(
      canEmbedNativePdf(
        'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36',
        true,
      ),
    ).toBe(true)

    expect(getSlidingPageWindow(1, 100)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11])
    expect(getSlidingPageWindow(20, 100)).toEqual([
      18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30,
    ])
    expect(getSlidingPageWindow(98, 100)).toEqual([96, 97, 98, 99, 100])

    const html = renderToStaticMarkup(
      <PdfStreamViewer
        docId="doc_1"
        initialPageCount={50}
        activePage={20}
        jumpSeq={1}
        onVisiblePageChange={() => {}}
      />,
    )
    for (let p = 18; p <= 30; p += 1) {
      expect(html).toContain(`data-stream-page="${p}"`)
    }
    expect(html).not.toContain('data-stream-page="17"')
    expect(html).not.toContain('data-stream-page="31"')
    expect(html).toContain('前 2 后 10')
  })
})
