import { describe, it, expect } from 'vitest'
import { createApp } from '../src/server.ts'
import { epub, temp } from './helpers.ts'
async function until(check: () => boolean) {
  for (let i = 0; i < 200; i++) {
    if (check()) return
    await new Promise((r) => setTimeout(r, 15))
  }
  throw new Error('Import timed out')
}
describe('browser upload API', () => {
  it('accepts file bytes, persists membership, parses EPUB, and serves previews with range requests', async () => {
    const s = await createApp({ dataDir: await temp(), port: 3210 }),
      http = s.app.listen(0, '127.0.0.1')
    await new Promise<void>((r) => http.once('listening', r))
    const url = `http://127.0.0.1:${(http.address() as any).port}`
    try {
      const b = await fetch(url + '/api/bootstrap'),
        cookie = b.headers.get('set-cookie')!.split(';')[0],
        boot = await b.json(),
        headers = { Cookie: cookie, 'X-Reader-CSRF': boot.csrf, 'Content-Type': 'application/octet-stream' }
      const folder = s.store.createFolder('Imported', null),
        set = s.store.saveSet(null, 'Set', []),
        params = new URLSearchParams({ name: 'example.epub', folderId: folder.id, setIds: set.id })
      const bytes = await epub()
      const upload = await fetch(url + '/api/import?' + params, {
        method: 'POST',
        headers,
        body: new Uint8Array(bytes),
      })
      expect(upload.status).toBe(201)
      const result = await upload.json()
      await until(() => s.store.document(result.document.id).state === 'ready')
      expect(s.store.getSet(set.id).documentIds).toContain(result.document.id)
      const content = await fetch(url + `/api/documents/${result.document.id}/content`, {
        headers: { Cookie: cookie },
      })
      expect(content.status).toBe(200)
      expect(JSON.stringify(await content.json())).toContain('measurable')
      const file = await fetch(url + `/api/documents/${result.document.id}/file`, {
        headers: { Cookie: cookie, Range: 'bytes=0-9' },
      })
      expect(file.status).toBe(206)
      expect(file.headers.get('content-security-policy')).toContain("frame-ancestors 'self'")
      const duplicate = await fetch(url + '/api/import?' + params, {
        method: 'POST',
        headers,
        body: new Uint8Array(bytes),
      })
      expect((await duplicate.json()).duplicate).toBe(true)
      const invalid = await fetch(url + '/api/import?name=broken.pdf', {
        method: 'POST',
        headers,
        body: 'not a PDF',
      })
      expect(invalid.status).toBe(400)
      expect(s.store.listDocuments()).toHaveLength(1)
    } finally {
      http.closeAllConnections()
      await new Promise<void>((r) => http.close(() => r()))
      await s.close()
    }
  })
})
