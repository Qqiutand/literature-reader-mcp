import { describe, it, expect } from 'vitest'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { PDFDocument } from 'pdf-lib'
import { createApp } from '../src/server.ts'
import { receiveAttachment } from '../src/attachments.ts'
import { canonicalizeBlockDrafts } from '../src/vendor/dsh/extraction/canonicalizer.ts'
import { temp, ingest, epub } from './helpers.ts'

describe('file delivery from hidden storage roots', () => {
  it('serves complete PDFs, EPUBs, attachments and assets under .local with Range and authentication intact', async () => {
    const root = join(await temp(), '.local', 'share', 'reader')
    const s = await createApp({ dataDir: root, port: 3210, queue: false })
    const server = s.app.listen(0, '127.0.0.1')
    await new Promise<void>((r) => server.once('listening', r))
    const url = `http://127.0.0.1:${(server.address() as any).port}`
    try {
      const p = await PDFDocument.create()
      p.addPage()
      const bytes = Buffer.from(await p.save())
      const doc = await ingest(s.store, s.files, bytes, 'Preview\nExample.pdf')
      const ebook = await ingest(s.store, s.files, await epub(), 'example.epub')
      const attached = await receiveAttachment(
        s.store,
        s.files,
        doc.id,
        'supplement.pdf',
        Readable.from([bytes]),
      )
      const note = await receiveAttachment(s.store, s.files, doc.id, 'note.md', Readable.from(['# Note']))
      const attachmentRef = attached.attachment.attachmentRef
      const image = Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
        'base64',
      )
      const assetPath = await s.files.asset(image)
      s.store.publish(
        doc.id,
        canonicalizeBlockDrafts([
          { type: 'image', page: 1, providerPageIndex: 0, text: 'Figure', assetPath },
        ]),
      )
      const fileUrl = `/api/documents/${doc.id}/file`
      expect((await fetch(url + fileUrl)).status).toBe(401)
      const bootstrap = await fetch(url + '/api/bootstrap')
      const cookie = bootstrap.headers.get('set-cookie')!.split(';')[0]
      const headers = { Cookie: cookie }
      const response = await fetch(url + fileUrl, { headers })
      expect(response.status).toBe(200)
      expect(response.headers.get('content-type')).toBe('application/pdf')
      expect(response.headers.get('content-security-policy')).toContain("frame-ancestors 'self'")
      expect(Buffer.from(await response.arrayBuffer())).toEqual(bytes)
      const part = await fetch(url + fileUrl, { headers: { ...headers, Range: 'bytes=0-31' } })
      expect(part.status).toBe(206)
      expect(part.headers.get('content-range')).toBe(`bytes 0-31/${bytes.length}`)
      expect(Buffer.from(await part.arrayBuffer())).toEqual(bytes.subarray(0, 32))
      const tooFar = await fetch(url + fileUrl, {
        headers: { ...headers, Range: `bytes=${bytes.length + 50}-` },
      })
      expect(tooFar.status).toBe(416)
      expect(tooFar.headers.get('content-type')).toContain('application/json')
      expect((await tooFar.json()).error.code).toBe('INVALID_RANGE')
      for (const path of [
        `/api/documents/${ebook.id}/file`,
        `/api/documents/${doc.id}/attachments/${attachmentRef}/file`,
        `/api/documents/${doc.id}/attachments/${note.attachment.attachmentRef}/file`,
        `/api/documents/${doc.id}/assets/${assetPath.slice(7)}`,
        `/api/documents/${doc.id}/attachments/${attachmentRef}/assets/${assetPath.slice(7)}`,
      ]) {
        const r = await fetch(url + path, { headers })
        expect(r.status, path).toBe(200)
        expect((await r.arrayBuffer()).byteLength).toBeGreaterThan(0)
      }
      const missing = s.store.addDocument({
        filename: 'missing.pdf',
        format: 'pdf',
        hash: 'f'.repeat(64),
        folderId: null,
        setIds: [],
      }).document
      const unavailable = await fetch(url + `/api/documents/${missing.id}/file`, { headers })
      expect(unavailable.status).toBe(404)
      expect(unavailable.headers.get('content-type')).toContain('application/json')
      expect(unavailable.headers.has('content-disposition')).toBe(false)
      expect((await unavailable.json()).error.code).toBe('FILE_NOT_FOUND')
      expect(
        (await fetch(url + `/api/documents/${ebook.id}/assets/${assetPath.slice(7)}`, { headers })).status,
      ).toBe(404)
    } finally {
      server.closeAllConnections()
      await new Promise<void>((r) => server.close(() => r()))
      await s.close()
    }
  })
})
