import { describe, expect, it } from 'vitest'
import { createApp } from '../src/server.ts'
import { invoke } from '../src/mcp.ts'
import { add, fixture, temp } from './helpers.ts'

const title = 'Introduction to Fourier Optics'

async function setup() {
  const { store } = await fixture(),
    doc = add(store, title),
    set = store.saveSet(null, 'Optics', [doc.id]),
    key = store.saveKey(null, 'Librarian', ['read', 'rename'], [set.id])
  return { store, doc, set, key, scope: { setRef: set.id, documentRef: doc.id } }
}

describe('editable document metadata', () => {
  it('writes authors with the rename key while leaving the title alone', async () => {
    const { store, doc, set, key, scope } = await setup()
    try {
      expect(() =>
        invoke(store, key.id, 'reader_rename_document', { ...scope, expectedVersion: doc.version }, 'test'),
      ).toThrow(/title 与 authors/)

      const authored = invoke(
        store,
        key.id,
        'reader_rename_document',
        { ...scope, authors: 'Goodman, Joseph W', expectedVersion: doc.version },
        'test',
      ) as any
      expect(authored).toMatchObject({ title, authors: 'Goodman, Joseph W' })
      expect(authored.version).toBe(doc.version + 1)

      const readOnly = store.saveKey(null, 'Reader', ['read'], [set.id])
      expect(() =>
        invoke(
          store,
          readOnly.id,
          'reader_rename_document',
          { ...scope, authors: 'Someone', expectedVersion: authored.version },
          'test',
        ),
      ).toThrow(/权限/)
    } finally {
      store.close()
    }
  })

  it('updates title and authors together, audits both, and clears authors on request', async () => {
    const { store, doc, key, scope } = await setup()
    try {
      const both = invoke(
        store,
        key.id,
        'reader_rename_document',
        {
          ...scope,
          title: 'Introduction to Fourier Optics, 4th ed',
          authors: 'Joseph W. Goodman',
          expectedVersion: doc.version,
        },
        'test',
      ) as any
      expect(both).toMatchObject({
        title: 'Introduction to Fourier Optics, 4th ed',
        authors: 'Joseph W. Goodman',
      })
      const audit = store.get<{ action: string; before_json: string; after_json: string }>(
        'SELECT action,before_json,after_json FROM audit WHERE document_id=? ORDER BY id DESC LIMIT 1',
        doc.id,
      )!
      expect(audit.action).toBe('metadata')
      expect(JSON.parse(audit.before_json)).toEqual({ title, authors: '' })
      expect(JSON.parse(audit.after_json)).toEqual({
        title: 'Introduction to Fourier Optics, 4th ed',
        authors: 'Joseph W. Goodman',
      })

      expect(() =>
        invoke(store, key.id, 'reader_rename_document', { ...scope, authors: '', expectedVersion: doc.version }, 'test'),
      ).toThrow(/修改/)
      const cleared = invoke(
        store,
        key.id,
        'reader_rename_document',
        { ...scope, authors: '', expectedVersion: both.version },
        'test',
      ) as any
      expect(cleared).toMatchObject({ title: 'Introduction to Fourier Optics, 4th ed', authors: '' })
    } finally {
      store.close()
    }
  })

  it('accepts authors from the browser API and still rejects unknown or empty patches', async () => {
    const app = await createApp({ dataDir: await temp(), port: 3210 }),
      http = app.app.listen(0, '127.0.0.1')
    await new Promise<void>((r) => http.once('listening', r))
    const url = `http://127.0.0.1:${(http.address() as any).port}`
    try {
      const boot = await fetch(url + '/api/bootstrap'),
        cookie = boot.headers.get('set-cookie')!.split(';')[0],
        csrf = (await boot.json()).csrf,
        doc = add(app.store, title),
        patch = (body: unknown) =>
          fetch(url + `/api/documents/${doc.id}`, {
            method: 'PATCH',
            headers: { Cookie: cookie, 'X-Reader-CSRF': csrf, 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          })

      const authored = await patch({ authors: 'Goodman, Joseph W', expectedVersion: doc.version })
      expect(authored.status).toBe(200)
      expect(app.store.document(doc.id)).toMatchObject({ title, authors: 'Goodman, Joseph W' })

      const renamed = await patch({ title: 'Fourier Optics', authors: 'J. W. Goodman', expectedVersion: doc.version + 1 })
      expect(renamed.status).toBe(200)
      expect(app.store.document(doc.id)).toMatchObject({ title: 'Fourier Optics', authors: 'J. W. Goodman' })

      expect((await patch({ authors: 'X', extra: true, expectedVersion: 3 })).status).toBe(400)
      expect((await patch({ expectedVersion: 3 })).status).toBe(400)
      expect(app.store.document(doc.id)).toMatchObject({ title: 'Fourier Optics', authors: 'J. W. Goodman' })
    } finally {
      http.closeAllConnections()
      await new Promise<void>((r) => http.close(() => r()))
      await app.close()
    }
  })
})
