import express from 'express'
import type { Server } from 'node:http'
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { readFile, readdir, stat, realpath, writeFile } from 'node:fs/promises'
import { basename, join, resolve, dirname, isAbsolute } from 'node:path'
import { homedir } from 'node:os'
import { Readable } from 'node:stream'
import { ZipFile } from 'yazl'
import { z } from 'zod'
import { Store, defaultMineru } from './store.ts'
import { Files, ImportQueue, validateMineru } from './importer.ts'
import {
  Installer,
  antigravityBundle,
  antigravityExposures,
  antigravityPluginDir,
  configuration,
  installSchema,
} from './configuration.ts'
import { mcpHandler } from './mcp.ts'
import { exportDocument, sniffMediaType } from './markdown-export.ts'
import { CoverCache } from './covers.ts'
import { PdfPageCache } from './pdf-pages.ts'
import { publicAttachment, receiveAttachment } from './attachments.ts'
import { ZoteroSync, defaultZoteroSettings, zoteroDocumentSource } from './zotero-sync.ts'
import {
  AppError,
  keySchema,
  setSchema,
  folderSchema,
  folderMembershipSchema,
  label,
  ref,
  mineruSchema,
  zoteroSettingsSchema,
  serviceSettingsSchema,
} from './types.ts'

export interface AppOptions {
  dataDir: string
  port: number
  webDir?: string
  queue?: boolean
  fetcher?: typeof fetch
  home?: string
}

// The storage root may contain .local (the default) or another hidden directory.
// Only the validated blob basename is a requested path; the root is trusted configuration.
function sendStoredFile(res: express.Response, path: string, next: express.NextFunction) {
  res.sendFile(basename(path), { root: dirname(path), dotfiles: 'deny' }, (error) => {
    if (!error) return
    if (res.headersSent) return next(error)
    res.removeHeader('Content-Disposition')
    res.type('application/json')
    const status = (error as any).status
    if (status === 404 || (error as any).code === 'ENOENT')
      return next(new AppError('FILE_NOT_FOUND', '文件不存在，请检查数据目录或从备份恢复原文件', 404))
    if (status === 416) return next(new AppError('INVALID_RANGE', '请求的文件范围超出大小，请刷新预览', 416))
    next(error)
  })
}
/** Blob files carry no extension, so serve the sniffed media type instead of octet-stream. */
async function assetContentType(res: express.Response, path: string) {
  const type = await sniffMediaType(path).catch(() => null)
  if (type) res.type(type.mediaType)
}
export async function createApp(options: AppOptions) {
  const store = new Store(options.dataDir),
    files = new Files(options.dataDir)
  await files.init()
  const queue = new ImportQueue(store, files, options.fetcher),
    endpoint = `http://127.0.0.1:${options.port}`,
    mcp = mcpHandler(store, endpoint),
    installer = new Installer(store, endpoint + '/mcp', options.home)
  const app = express(),
    sessions = new Map<string, { csrf: string; expires: number }>()
  const zotero = new ZoteroSync(store, files, queue)
  const covers = new CoverCache()
  const pdfPages = new PdfPageCache()
  app.disable('x-powered-by')
  const envAllowedHosts = (process.env.LITERATURE_READER_ALLOWED_HOSTS ?? '')
    .split(',')
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean)
  app.use((req, res, next) => {
    const host = req.headers.host ?? ''
    let parsed: URL
    try {
      parsed = new URL('http://' + host)
    } catch {
      res.status(400).end()
      return
    }
    const savedHosts = store.setting<{ port?: number; allowedHosts?: string[] }>('service', {}).allowedHosts ?? []
    const allowed = new Set(['127.0.0.1', 'localhost', '[::1]', ...envAllowedHosts, ...savedHosts])
    if (!allowed.has(parsed.hostname.toLowerCase())) {
      res.status(403).json({ error: { message: '只允许本机或已授权隧道域名访问；请在系统设置中添加域名或使用 SSH 隧道' } })
      return
    }
    const origin = req.headers.origin
    if (origin && origin !== `http://${host}` && origin !== `https://${host}` && origin !== endpoint && origin !== 'http://127.0.0.1:5173') {
      res.status(403).json({ error: { message: '拒绝跨站访问' } })
      return
    }
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Referrer-Policy', 'no-referrer')
    if (req.path.startsWith('/api') || req.path.startsWith('/mcp')) {
      res.setHeader('Cache-Control', 'no-store')
    }
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; frame-src 'self' blob:; object-src 'self'; connect-src 'self'; worker-src 'self'; manifest-src 'self'; frame-ancestors 'none'; base-uri 'none'",
    )
    next()
  })
  app.all('/mcp', express.raw({ type: () => true, limit: '1mb' }), async (req, res, next) => {
    try {
      if (!/^Bearer [^\s,]{1,256}$/i.test(req.headers.authorization ?? ''))
        throw new AppError('UNAUTHORIZED', '需要配置 Bearer Token；此服务不使用 OAuth 登录', 401)
      const key = store.authenticate(req.headers.authorization!.slice(7)),
        headers = new Headers()
      for (const [k, v] of Object.entries(req.headers))
        if (v !== undefined) headers.set(k, Array.isArray(v) ? v.join(',') : v)
      const controller = new AbortController()
      res.on('close', () => {
        if (!res.writableEnded) controller.abort()
      })
      const request = new Request(endpoint + '/mcp', {
        method: req.method,
        headers,
        signal: controller.signal,
        ...(['GET', 'HEAD', 'DELETE'].includes(req.method) ? {} : { body: new Uint8Array(req.body ?? []) }),
      })
      const result = await mcp.fetch(request, {
        authInfo: { token: '[redacted]', clientId: key.id, scopes: key.permissions },
      })
      res.status(result.status)
      result.headers.forEach((v, k) => res.setHeader(k, v))
      res.end(Buffer.from(await result.arrayBuffer()))
    } catch (e) {
      next(e)
    }
  })
  app.get('/api/bootstrap', (req, res) => {
    if (req.headers.authorization) {
      res.status(403).end()
      return
    }
    let sid = (req.headers.cookie ?? '').match(/(?:^|; )lr_admin=([a-f0-9]+)/)?.[1]
    let session = sid ? sessions.get(sid) : undefined
    if (!session || session.expires < Date.now()) {
      sid = randomBytes(32).toString('hex')
      session = { csrf: randomBytes(32).toString('hex'), expires: Date.now() + 86400000 }
      sessions.set(sid, session)
      res.cookie('lr_admin', sid, { httpOnly: true, sameSite: 'strict', maxAge: 86400000, path: '/' })
      for (const [id, s] of sessions) if (s.expires < Date.now()) sessions.delete(id)
    }
    res.json({ csrf: session.csrf, endpoint: endpoint + '/mcp', dataDir: store.root, version: '0.1.0' })
  })
  app.use('/api', (req, res, next) => {
    if (req.headers.authorization) throw new AppError('FORBIDDEN', 'MCP 密钥不能访问浏览器管理接口', 403)
    const sid = (req.headers.cookie ?? '').match(/(?:^|; )lr_admin=([a-f0-9]+)/)?.[1],
      session = sid ? sessions.get(sid) : undefined
    if (!session || session.expires < Date.now()) throw new AppError('UNAUTHORIZED', '请刷新管理页面', 401)
    if (!['GET', 'HEAD'].includes(req.method)) {
      const token = req.headers['x-reader-csrf']
      if (
        typeof token !== 'string' ||
        token.length !== session.csrf.length ||
        !timingSafeEqual(Buffer.from(token), Buffer.from(session.csrf))
      )
        throw new AppError('FORBIDDEN', '管理操作缺少页面确认凭据', 403)
    }
    next()
  })
  app.post('/api/documents/:id/attachments', async (req, res) => {
    const name = z.string().min(1).max(500).parse(req.query.name)
    const result = await receiveAttachment(store, files, String(req.params.id), name, req)
    queue.wake()
    res.status(201).json(result)
  })
  app.post('/api/import', async (req, res, next) => {
    try {
      const q = z
          .object({
            name: z.string().min(1).max(1024),
            folderId: ref.optional(),
            folderIds: z.string().default(''),
            setIds: z.string().default(''),
          })
          .parse(req.query),
        name = basename(q.name.replaceAll('\\', '/')),
        format = name.toLowerCase().endsWith('.pdf')
          ? 'pdf'
          : name.toLowerCase().endsWith('.epub')
            ? 'epub'
            : null
      if (!format) throw new AppError('UNSUPPORTED_FORMAT', '只支持 PDF 和 EPUB')
      if (q.folderId) store.folder(q.folderId)
      const folderIds = q.folderIds ? z.array(ref).max(1000).parse(q.folderIds.split(',')) : []
      folderIds.forEach((f) => store.folder(f))
      const setIds = q.setIds ? q.setIds.split(',') : []
      setIds.forEach((s) => store.getSet(s))
      const received = await files.receive(req, 512 * 1024 ** 2)
      if (
        !received.size ||
        (format === 'pdf'
          ? !received.prefix.toString('ascii').startsWith('%PDF-')
          : !received.prefix.toString('ascii').startsWith('PK'))
      ) {
        await received.discard()
        throw new AppError('INVALID_FILE', '文件内容与格式不匹配')
      }
      await received.commit()
      const result = store.addDocument({
        filename: name,
        format,
        hash: received.hash,
        folderId: q.folderId ?? null,
        folderIds,
        setIds,
      })
      queue.wake()
      res.status(201).json(result)
    } catch (e) {
      next(e)
    }
  })
  app.use('/api', express.json({ limit: '2mb' }))
  app.get('/api/zotero/status', (_req, res) => res.json(zotero.status()))
  app.post('/api/zotero/preview', async (_req, res) => res.json(await zotero.preview()))
  app.post('/api/zotero/sync', async (req, res) => {
    const args = z.object({ previewId: z.string().uuid(), allowCloud: z.boolean() }).strict().parse(req.body)
    res.json(await zotero.sync(args.previewId, args.allowCloud))
  })
  app.get('/api/state', (req, res) => {
    const body = JSON.stringify({
      documents: store.listDocuments().map((d) => ({ ...d, zotero: zoteroDocumentSource(store, d.id) })),
      folders: store.folders(),
      sets: store.sets(),
      keys: store.keys(),
      jobs: store.publicJobs(),
      proposals: store.proposals(),
      setFolders: store.setFolders(),
    })
    const etag = `"${createHash('sha1').update(body).digest('base64url')}"`
    res.setHeader('Cache-Control', 'private, no-cache')
    res.setHeader('ETag', etag)
    if (req.headers['if-none-match'] === etag) {
      res.status(304).end()
      return
    }
    res.type('application/json').send(body)
  })
  app.get('/api/search', (req, res) => {
    const a = z
      .object({
        q: z.string().trim().min(1).max(200),
        setId: ref.optional(),
        limit: z.coerce.number().int().min(1).max(50).default(20),
        offset: z.coerce.number().int().min(0).default(0),
      })
      .parse(req.query)
    const allDocs = store.listDocuments()
    const docMap = new Map(allDocs.map((d) => [d.id, d]))
    const targetDocIds = a.setId
      ? store.getSet(a.setId).documentIds.filter((id) => docMap.has(id))
      : allDocs.map((d) => d.id)
    const attachments = targetDocIds
      .flatMap((id) => store.attachments(id))
      .filter((att) => att.parsed_document_id)
    const ids = [...new Set([...targetDocIds, ...attachments.map((att) => att.parsed_document_id!)])]
    const result = store.search(ids, a.q, a.limit, a.offset, targetDocIds)
    const targetSet = new Set(targetDocIds)
    res.json({
      ...result,
      results: result.results.map((r) => {
        if (targetSet.has(r.documentRef)) {
          const doc = docMap.get(r.documentRef)
          return {
            ...r,
            parentTitle: doc?.title ?? r.title,
            docFormat: doc?.format ?? 'pdf',
          }
        }
        const att = attachments.find((item) => item.parsed_document_id === r.documentRef)!
        const parentDoc = docMap.get(att.document_id)
        return {
          ...r,
          documentRef: att.document_id,
          parentTitle: parentDoc?.title ?? att.name,
          docFormat: parentDoc?.format ?? 'pdf',
          attachmentRef: att.id,
          attachmentName: att.name,
          sourceKind: 'attachment',
        }
      }),
    })
  })
  app.post('/api/folders', (req, res) => {
    const a = folderSchema.parse(req.body)
    res.json(store.createFolder(a.name, a.parentId))
  })
  app.patch('/api/folders/:id', (req, res) => {
    const a = z.object({ name: label }).strict().parse(req.body)
    store.renameFolder(String(req.params.id), a.name)
    res.json({ ok: true })
  })
  app.delete('/api/folders/:id', (req, res) => {
    z.object({ policy: z.literal('promote_contents') })
      .strict()
      .parse(req.body)
    store.deleteFolder(String(req.params.id), 'documents')
    res.json({ ok: true })
  })
  app.delete('/api/documents/:id', (req, res) => {
    z.object({ policy: z.literal('remove_from_library') })
      .strict()
      .parse(req.body)
    store.removeDocument(String(req.params.id))
    res.json({ ok: true })
  })
  app.delete('/api/documents/:id/attachments/:attachmentId', (req, res) => {
    store.deleteAttachment(String(req.params.id), String(req.params.attachmentId))
    res.json({ ok: true })
  })
  app.post('/api/documents/move', (req, res) => {
    const a = z
      .object({ documentIds: z.array(ref).min(1), folderId: ref.nullable() })
      .strict()
      .parse(req.body)
    store.transaction(() => a.documentIds.forEach((d) => store.move(d, a.folderId)))
    res.json({ ok: true })
  })
  app.post('/api/documents/folders', (req, res) => {
    const a = folderMembershipSchema.parse(req.body)
    res.json({
      documents: store.changeDocumentFolders(a.documentIds, a.folderIds, a.mode, a.expectedVersions),
    })
  })
  app.post('/api/documents/remove', (req, res) => {
    const a = z
      .object({ documentIds: z.array(ref).min(1).max(10000), policy: z.literal('remove_from_library') })
      .strict()
      .parse(req.body)
    store.removeDocuments(a.documentIds)
    res.json({ ok: true })
  })
  app.patch('/api/documents/:id', (req, res) => {
    const a = z
      .object({
        title: label.optional(),
        authors: z.string().trim().max(300).optional(),
        expectedVersion: z.number().int().positive(),
      })
      .strict()
      .parse(req.body)
    if (a.title === undefined && a.authors === undefined)
      throw new AppError('INVALID_ARGS', 'title 与 authors 至少提供一项')
    res.json(
      store.updateMetadata(
        String(req.params.id),
        { title: a.title, authors: a.authors },
        a.expectedVersion,
        'browser',
      ),
    )
  })
  app.post('/api/documents/reindex-epubs', async (_req, res) => {
    res.json(await queue.reindexAllEpubs())
  })
  app.post('/api/documents/:id/reindex', async (req, res) => {
    res.json(await queue.reindexEpub(String(req.params.id)))
  })
  app.post('/api/documents/:id/summary', (req, res) => {
    const a = z
      .object({ text: z.string().trim().min(1).max(4000), expectedVersion: z.number().int().positive() })
      .strict()
      .parse(req.body)
    res.json(store.saveSummary(String(req.params.id), a.text, a.expectedVersion, 'browser', 'human'))
  })
  app.get('/api/documents/:id/content', (req, res) => {
    const doc = store.document(String(req.params.id)),
      start = z.coerce.number().int().min(0).default(0).parse(req.query.start),
      page = z.coerce.number().int().min(1).optional().parse(req.query.page)
    if (doc.content_hash && req.query.v === doc.content_hash.slice(0, 12)) {
      res.setHeader('Cache-Control', 'private, max-age=31536000, immutable')
    }
    res.json({
      document: doc,
      outline: store.outline(doc.id),
      ...store.read(doc.id, page ? store.ordinalAtPage(doc.id, page) : start, 0, 24000),
    })
  })
  app.get('/api/storage', (_req, res) =>
    res.json({
      dataDir: files.root,
      originalsDir: join(files.root, 'originals'),
      attachmentsDir: join(files.root, 'attachments'),
    }),
  )
  app.get('/api/documents/:id/attachments', (req, res) =>
    res.json(store.attachments(String(req.params.id)).map(publicAttachment)),
  )
  app.get('/api/documents/:id/attachments/:attachmentId/text', (req, res) => {
    const offset = z.coerce.number().int().min(0).default(0).parse(req.query.offset)
    const start = z.coerce.number().int().min(0).default(0).parse(req.query.startOrdinal)
    const char = z.coerce.number().int().min(0).default(0).parse(req.query.charOffset)
    res.json(
      store.readAttachment(
        String(req.params.id),
        String(req.params.attachmentId),
        offset,
        24000,
        start,
        char,
      ),
    )
  })
  app.get('/api/documents/:id/attachments/:attachmentId/outline', (req, res) => {
    const a = store.attachment(String(req.params.id), String(req.params.attachmentId))
    res.json(a.parsed_document_id ? store.outline(a.parsed_document_id) : [])
  })
  app.get('/api/documents/:id/attachments/:attachmentId/assets/:hash', async (req, res, next) => {
    const a = store.attachment(String(req.params.id), String(req.params.attachmentId))
    const hash = z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .parse(req.params.hash)
    if (
      !a.parsed_document_id ||
      !store.get(
        'SELECT 1 FROM chunks WHERE document_id=? AND data LIKE ? LIMIT 1',
        a.parsed_document_id,
        `%sha256/${hash}%`,
      )
    )
      throw new AppError('NOT_FOUND', '附件图片不存在', 404)
    const file = join(files.root, 'assets', hash)
    await assetContentType(res, file)
    sendStoredFile(res, file, next)
  })
  app.get('/api/documents/:id/attachments/:attachmentId/file', (req, res, next) => {
    const a = store.attachment(String(req.params.id), String(req.params.attachmentId))
    res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'self'")
    res.type(a.media_type.startsWith('text/') ? 'text/plain; charset=utf-8' : a.media_type)
    res.setHeader(
      'Content-Disposition',
      `${req.query.download ? 'attachment' : 'inline'}; filename*=UTF-8''${encodeURIComponent(a.name)}`,
    )
    sendStoredFile(res, a.parsed_document_id ? files.original(a.hash) : files.attachment(a.hash), next)
  })
  app.get('/api/documents/:id/read', (req, res) => {
    const a = z
      .object({
        startOrdinal: z.coerce.number().int().min(0).default(0),
        charOffset: z.coerce.number().int().min(0).default(0),
        beforeOrdinal: z.coerce.number().int().min(0).optional(),
      })
      .parse(req.query)
    if (a.beforeOrdinal !== undefined) {
      res.json(store.readBefore(String(req.params.id), a.beforeOrdinal, 24000))
      return
    }
    res.json(store.read(String(req.params.id), a.startOrdinal, a.charOffset, 24000))
  })
  app.get('/api/documents/:id/file', (req, res, next) => {
    const doc = store.document(String(req.params.id))
    res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'self'")
    res.setHeader('ETag', `"${doc.hash}"`)
    res.setHeader(
      'Cache-Control',
      !req.query.download && req.query.h === doc.hash.slice(0, 12)
        ? 'private, max-age=31536000, immutable'
        : 'private, max-age=3600',
    )
    res.type(doc.format === 'pdf' ? 'application/pdf' : 'application/epub+zip')
    res.setHeader(
      'Content-Disposition',
      `${req.query.download ? 'attachment' : 'inline'}; filename*=UTF-8''${encodeURIComponent(doc.filename)}`,
    )
    sendStoredFile(res, files.original(doc.hash), next)
  })
  app.get('/api/documents/:id/cover', async (req, res, next) => {
    try {
      const doc = store.document(String(req.params.id))
      const coverPath = await covers.ensure(files, doc)
      if (!coverPath) {
        res.setHeader('Cache-Control', 'private, max-age=300')
        res.status(404).end()
        return
      }
      res.setHeader('Content-Security-Policy', "default-src 'none'")
      res.setHeader('Cache-Control', 'private, max-age=31536000, immutable')
      await assetContentType(res, coverPath)
      sendStoredFile(res, coverPath, next)
    } catch (e) {
      next(e)
    }
  })
  app.get('/api/documents/:id/pdf-meta', async (req, res, next) => {
    try {
      const doc = store.document(String(req.params.id))
      if (doc.format !== 'pdf') throw new AppError('UNSUPPORTED_FORMAT', '仅支持 PDF 页面元数据', 400)
      const meta = await pdfPages.inspect(files, doc)
      if (!meta) throw new AppError('FILE_NOT_FOUND', '文件不存在，请检查数据目录或从备份恢复原文件', 404)
      if (!doc.page_count && meta.pageCount > 0) {
        store.run('UPDATE documents SET page_count=? WHERE id=? AND page_count IS NULL', meta.pageCount, doc.id)
      }
      res.setHeader(
        'Cache-Control',
        req.query.h === doc.hash.slice(0, 12) ? 'private, max-age=31536000, immutable' : 'private, max-age=3600',
      )
      res.json(meta)
    } catch (e) {
      next(e)
    }
  })
  app.get('/api/documents/:id/pages/:page', async (req, res, next) => {
    try {
      const doc = store.document(String(req.params.id))
      if (doc.format !== 'pdf') throw new AppError('UNSUPPORTED_FORMAT', '仅支持 PDF 按页渲染', 400)
      const page = z.coerce.number().int().min(1).max(20000).parse(req.params.page)
      const abort = new AbortController()
      res.on('close', () => {
        if (!res.writableEnded) abort.abort()
      })
      const pagePath = await pdfPages.ensurePage(files, doc, page, abort.signal)
      if (abort.signal.aborted || res.writableEnded) return
      if (!pagePath) throw new AppError('NOT_FOUND', 'PDF 页码超出范围或无法渲染', 404)
      res.setHeader('Content-Security-Policy', "default-src 'none'")
      res.setHeader(
        'Cache-Control',
        req.query.h === doc.hash.slice(0, 12) ? 'private, max-age=31536000, immutable' : 'private, max-age=3600',
      )
      res.type('image/jpeg')
      sendStoredFile(res, pagePath, next)
    } catch (e) {
      next(e)
    }
  })
  app.get('/api/documents/:id/export', async (req, res) => {
    const exported = await exportDocument(store, String(req.params.id))
    res.type('text/markdown')
    res.setHeader(
      'Content-Disposition',
      `attachment; filename*=UTF-8''${encodeURIComponent(exported.title + '.md')}`,
    )
    res.send(exported.markdown)
  })
  app.get('/api/documents/:id/export.zip', async (req, res) => {
    const exported = await exportDocument(store, String(req.params.id)),
      name = exported.title.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').trim().slice(0, 120) || 'document',
      zip = new ZipFile()
    zip.addBuffer(Buffer.from(exported.markdown, 'utf8'), `${name}.md`)
    for (const asset of exported.assets)
      zip.addFile(join(store.root, 'assets', asset.assetRef.slice(7)), asset.path)
    res.type('application/zip')
    res.setHeader(
      'Content-Disposition',
      `attachment; filename*=UTF-8''${encodeURIComponent(exported.title + '.zip')}`,
    )
    zip.outputStream.pipe(res)
    zip.end()
  })
  app.get('/api/documents/:id/assets/:hash', async (req, res, next) => {
    const doc = store.document(String(req.params.id)),
      h = z
        .string()
        .regex(/^[a-f0-9]{64}$/)
        .parse(req.params.hash),
      file = join(files.root, 'assets', h)
    const owned = store.get(
      'SELECT 1 FROM chunks WHERE document_id=? AND data LIKE ? LIMIT 1',
      doc.id,
      `%sha256/${h}%`,
    )
    if (!owned) throw new AppError('NOT_FOUND', '图片不存在', 404)
    res.setHeader('Cache-Control', 'private, max-age=31536000, immutable')
    await assetContentType(res, file)
    sendStoredFile(res, file, next)
  })
  app.get('/api/documents/:id/history', (req, res) => {
    store.document(String(req.params.id))
    res.json(
      store.all('SELECT * FROM audit WHERE document_id=? ORDER BY id DESC LIMIT 100', String(req.params.id)),
    )
  })
  app.post('/api/sets', (req, res) => {
    const a = setSchema.parse(req.body)
    res.json(store.saveSet(null, a.name, a.documentIds, a.folderId))
  })
  app.put('/api/sets/:id', (req, res) => {
    const a = setSchema.parse(req.body)
    res.json(store.saveSet(String(req.params.id), a.name, a.documentIds, a.folderId))
  })
  app.post('/api/set-folders', (req, res) => {
    const a = folderSchema.parse(req.body)
    res.json(store.saveSetFolder(null, a.name, a.parentId))
  })
  app.put('/api/set-folders/:id', (req, res) => {
    const a = folderSchema.parse(req.body)
    res.json(store.saveSetFolder(String(req.params.id), a.name, a.parentId))
  })
  app.delete('/api/sets/:id', (req, res) => {
    store.deleteSet(String(req.params.id))
    res.json({ ok: true })
  })
  app.delete('/api/set-folders/:id', (req, res) => {
    z.object({ policy: z.literal('promote_contents') })
      .strict()
      .parse(req.body)
    store.deleteFolder(String(req.params.id), 'sets')
    res.json({ ok: true })
  })
  app.post('/api/keys', (req, res) => {
    const a = keySchema.parse(req.body)
    res.json(store.saveKey(null, a.name, a.permissions, a.setIds, a.folderGrants, a.allBooks))
  })
  app.put('/api/keys/:id', (req, res) => {
    const a = keySchema.parse(req.body)
    res.json(
      store.saveKey(String(req.params.id), a.name, a.permissions, a.setIds, a.folderGrants, a.allBooks),
    )
  })
  app.get('/api/keys/:id', (req, res) => {
    const { token_hash, ...key } = store.key(String(req.params.id)),
      exposure = z.enum(antigravityExposures).catch('direct').parse(req.query.exposure)
    res.json({
      ...key,
      configurations: Object.fromEntries(
        ['codex', 'claude', 'antigravity', 'pi'].map((c) => [
          c,
          configuration(c as any, key, endpoint + '/mcp', exposure),
        ]),
      ),
    })
  })
  app.post('/api/configuration/bundle', (req, res) => {
    const a = z
        .object({ keyId: z.string(), exposure: z.enum(antigravityExposures).default('direct') })
        .strict()
        .parse(req.body),
      bundle = antigravityBundle(store.key(a.keyId), endpoint + '/mcp', a.exposure),
      zip = new ZipFile()
    for (const [rel, text] of Object.entries(bundle.files))
      zip.addBuffer(Buffer.from(text, 'utf8'), `${antigravityPluginDir}/${rel}`)
    res.type('application/zip')
    res.setHeader(
      'Content-Disposition',
      "attachment; filename*=UTF-8''literature-reader-plugin.zip",
    )
    zip.outputStream.pipe(res)
    zip.end()
  })
  app.delete('/api/keys/:id', (req, res) => {
    store.key(String(req.params.id))
    store.run('UPDATE keys SET revoked=1,token_secret=? WHERE id=?', '', String(req.params.id))
    res.json({ ok: true })
  })
  app.get('/api/settings', (_req, res) => {
    const zoteroCfg = store.setting('zotero', defaultZoteroSettings)
    const serviceCfg = store.setting<{ port?: number; allowedHosts?: string[] }>('service', {
      port: options.port,
      allowedHosts: [],
    })
    res.json({
      mineru: store.setting('mineru', defaultMineru),
      zotero: {
        ...defaultZoteroSettings,
        ...zoteroCfg,
        effectiveStorageDir:
          zoteroCfg.storageDir || process.env.LITERATURE_ZOTERO_STORAGE || join(homedir(), 'Zotero/storage'),
      },
      service: {
        currentPort: options.port,
        configuredPort: serviceCfg.port ?? options.port,
        allowedHosts: serviceCfg.allowedHosts ?? [],
        mcpEndpoint: endpoint + '/mcp',
      },
    })
  })
  app.put('/api/settings', async (req, res, next) => {
    try {
      const payload = z
        .object({
          mineru: mineruSchema.optional(),
          zotero: zoteroSettingsSchema.optional(),
          service: serviceSettingsSchema.optional(),
        })
        .strict()
        .refine((v) => v.mineru || v.zotero || v.service, '请提供至少一项设置')
        .parse(req.body)
      if (payload.mineru) {
        store.setSetting('mineru', validateMineru(payload.mineru))
        queue.wake()
      }
      if (payload.zotero) {
        store.setSetting('zotero', payload.zotero)
      }
      if (payload.service) {
        const prev = store.setting<{ port?: number; allowedHosts?: string[] }>('service', {})
        const nextService = {
          port: payload.service.port,
          allowedHosts: payload.service.allowedHosts ?? prev.allowedHosts ?? [],
        }
        store.setSetting('service', nextService)
        await writeFile(
          join(store.root, 'service-port.json'),
          JSON.stringify({ port: nextService.port }, null, 2),
          { mode: 0o600 },
        )
      }
      res.json({ ok: true })
    } catch (e) {
      next(e)
    }
  })
  app.post('/api/jobs/:id/retry', (req, res) => {
    const a = z
      .object({ allowResubmit: z.boolean().default(false) })
      .strict()
      .parse(req.body)
    queue.retry(String(req.params.id), a.allowResubmit)
    res.json({ ok: true })
  })
  app.post('/api/proposals/:id/decision', (req, res) => {
    const { approve } = z.object({ approve: z.boolean() }).strict().parse(req.body)
    res.json(store.decide(String(req.params.id), approve))
  })
  app.post('/api/proposals/:id/archive', (req, res) => {
    const { archived } = z.object({ archived: z.boolean() }).strict().parse(req.body)
    res.json(store.archiveProposal(String(req.params.id), archived))
  })
  app.post('/api/configuration/preview', async (req, res) =>
    res.json(await installer.preview(installSchema.parse(req.body))),
  )
  app.post('/api/configuration/install', async (req, res) =>
    res.json(await installer.install(z.object({ previewId: z.string() }).strict().parse(req.body).previewId)),
  )
  app.post('/api/configuration/undo', async (req, res) =>
    res.json(await installer.undo(z.object({ undoId: z.string() }).strict().parse(req.body).undoId)),
  )
  app.get('/api/workspace-folders', async (req, res) => {
    const requested = z.string().trim().max(4096).optional().parse(req.query.path)
    const home = options.home ?? homedir()
    const target =
      !requested || requested === '~'
        ? home
        : requested.startsWith('~/')
          ? join(home, requested.slice(2))
          : requested
    if (!isAbsolute(target))
      throw new AppError('INVALID_PATH', '请输入文件夹的完整路径，或直接选择文件夹', 400)
    try {
      const path = await realpath(target)
      const folders = (await readdir(path, { withFileTypes: true }))
        .filter((f) => f.isDirectory() && !f.name.startsWith('.'))
        .map((f) => ({ name: f.name, path: join(path, f.name) }))
        .sort((a, b) => a.name.localeCompare(b.name))
      res.json({ path, parent: dirname(path), folders })
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code === 'ENOENT' || code === 'ENOTDIR')
        throw new AppError('INVALID_PATH', '文件夹不存在，请检查路径或从主目录重新选择', 400)
      if (code === 'EACCES' || code === 'EPERM')
        throw new AppError('FORBIDDEN', '服务没有权限浏览这个文件夹，请选择其他目录', 403)
      throw error
    }
  })
  const web = resolve(options.webDir ?? join(import.meta.dirname, '../dist/web'))
  app.use('/assets', express.static(join(web, 'assets'), { immutable: true, maxAge: '365d' }))
  app.use(express.static(web, { maxAge: 0 }))
  app.get('/', (_req, res) => {
    res.setHeader('Cache-Control', 'no-cache')
    res.sendFile(join(web, 'index.html'))
  })
  app.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    if (res.headersSent) {
      res.end()
      return
    }
    if (error instanceof AppError)
      res.status(error.status).json({ error: { code: error.code, message: error.message } })
    else if (error instanceof z.ZodError)
      res.status(400).json({
        error: {
          code: 'INVALID_ARGS',
          message: error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '),
        },
      })
    else if ((error as any)?.type === 'entity.too.large')
      res.status(413).json({ error: { code: 'REQUEST_TOO_LARGE', message: '请求内容超过大小限制' } })
    else
      res
        .status(500)
        .json({ error: { code: 'INTERNAL_ERROR', message: '操作失败，请检查服务设置、文件权限或目标路径' } })
  })
  if (options.queue !== false) queue.start()
  return {
    app,
    store,
    queue,
    files,
    close: async () => {
      await zotero.close()
      await queue.stop()
      await mcp.close()
      store.close()
    },
  }
}
