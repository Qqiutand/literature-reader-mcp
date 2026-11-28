import { describe, it, expect } from 'vitest'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createApp } from '../src/server.ts'
import { add, temp } from './helpers.ts'

async function setup() {
  const home = await temp()
  const service = await createApp({ dataDir: await temp(), home, port: 3210, queue: false })
  const http = service.app.listen(0, '127.0.0.1')
  await new Promise<void>((resolve) => http.once('listening', resolve))
  const url = `http://127.0.0.1:${(http.address() as any).port}`
  const bootstrap = await fetch(url + '/api/bootstrap')
  const cookie = bootstrap.headers.get('set-cookie')!.split(';')[0]
  const { csrf } = await bootstrap.json()
  const headers = { Cookie: cookie, 'Content-Type': 'application/json', 'X-Reader-CSRF': csrf }
  return {
    home,
    service,
    url,
    headers,
    close: async () => {
      http.closeAllConnections()
      await new Promise<void>((resolve) => http.close(() => resolve()))
      await service.close()
    },
  }
}

describe('browser management', () => {
  it('opens the folder picker without a path, navigates directories, and does not write configuration', async () => {
    const s = await setup()
    try {
      await mkdir(join(s.home, 'Project with spaces'))
      await mkdir(join(s.home, '.hidden'))
      await writeFile(join(s.home, 'not-a-directory.txt'), 'example')
      expect((await fetch(s.url + '/api/workspace-folders')).status).toBe(401)
      const listing = await fetch(s.url + '/api/workspace-folders', { headers: s.headers })
      expect(listing.status).toBe(200)
      const data = await listing.json()
      expect(data.path).toBe(s.home)
      expect(data.folders).toEqual([
        { name: 'Project with spaces', path: join(s.home, 'Project with spaces') },
      ])
      const nested = await fetch(
        s.url + '/api/workspace-folders?path=' + encodeURIComponent(data.folders[0].path),
        { headers: s.headers },
      )
      expect(await nested.json()).toMatchObject({ parent: s.home, folders: [] })
      const bad = await fetch(
        s.url + '/api/workspace-folders?path=' + encodeURIComponent(join(s.home, 'missing')),
        { headers: s.headers },
      )
      expect(bad.status).toBe(400)
      expect((await bad.json()).error.message).toContain('文件夹不存在')
      const relative = await fetch(s.url + '/api/workspace-folders?path=relative', { headers: s.headers })
      expect(relative.status).toBe(400)
      const homeAlias = await fetch(s.url + '/api/workspace-folders?path=~', { headers: s.headers })
      expect((await homeAlias.json()).path).toBe(s.home)
    } finally {
      await s.close()
    }
  })

  it('archives only decided proposals with browser CSRF, not a MCP key', async () => {
    const s = await setup()
    try {
      const store = s.service.store
      const doc = add(store)
      const set = store.saveSet(null, 'Set', [doc.id])
      const key = store.saveKey(null, 'Organizer', ['organize'], [set.id])
      const p = store.propose(key.id, [{ kind: 'move_document', documentRef: doc.id, folderRef: null }], '')
      const url = s.url + '/api/proposals/' + p.id + '/archive'
      const body = JSON.stringify({ archived: true })
      expect((await fetch(url, { method: 'POST', headers: s.headers, body })).status).toBe(409)
      store.decide(p.id, false)
      expect(
        (await fetch(url, { method: 'POST', headers: { ...s.headers, 'X-Reader-CSRF': '' }, body })).status,
      ).toBe(403)
      expect(
        (
          await fetch(url, {
            method: 'POST',
            headers: { ...s.headers, Authorization: `Bearer ${key.token_secret}` },
            body,
          })
        ).status,
      ).toBe(403)
      const result = await fetch(url, { method: 'POST', headers: s.headers, body })
      expect(result.status).toBe(200)
      expect((await result.json()).archivedAt).toBeGreaterThan(0)
      const restore = await fetch(url, {
        method: 'POST',
        headers: s.headers,
        body: JSON.stringify({ archived: false }),
      })
      expect(await restore.json()).toMatchObject({ status: 'rejected' })
      expect(store.proposal(p.id).archivedAt).toBeUndefined()
    } finally {
      await s.close()
    }
  })
})
