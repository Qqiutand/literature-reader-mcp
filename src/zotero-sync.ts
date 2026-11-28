import { createHash, randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { realpath, stat, open, mkdir, writeFile } from 'node:fs/promises'
import { basename, extname, join, relative, isAbsolute } from 'node:path'
import { homedir } from 'node:os'
import { Store, defaultMineru } from './store.ts'
import { Files, ImportQueue } from './importer.ts'
import { AppError, type ZoteroSettings } from './types.ts'

export const DEFAULT_ZOTERO_MCP_PORT = 23120
export const DEFAULT_ZOTERO_ROOT_NAME = 'Zotero 文献'
export const defaultZoteroSettings: ZoteroSettings = {
  port: DEFAULT_ZOTERO_MCP_PORT,
  storageDir: '',
}

const STATE = 'zotero-sync:v1'
const ACTOR = 'zotero-sync'
const digest = (v: unknown) => createHash('sha256').update(JSON.stringify(v)).digest('hex')
export type Collection = { key: string; name: string; parent: string | null }
export type SourceFile = { key: string; name: string; path?: string; type?: string }
export type SourceItem = {
  key: string
  title: string
  authors: string
  collections: string[]
  files: SourceFile[]
  version?: number
  doi?: string
  url?: string
  date?: string
}
export type Source = { collections: Collection[]; items: SourceItem[] }
type Issue = { itemKey?: string; title: string; file?: string; reason: string }
type Candidate = {
  hash: string
  path: string
  size: number
  format: 'pdf' | 'epub'
  name: string
  sources: { itemKey: string; attachmentKey: string; title: string; authors: string; collections: string[] }[]
}
type State = {
  revision: number
  rootId?: string
  setId?: string
  collections: Record<string, { id: string; name: string; parent: string | null }>
  files: Record<
    string,
    { docId: string; managedFolders: string[]; title: string; authors: string; itemKeys?: string[] }
  >
  links: Record<string, { hash: string; docId: string }>
  items: Record<string, Omit<SourceItem, 'files'>>
  lastReport?: any
}
const emptyState = (): State => ({ revision: 0, collections: {}, files: {}, links: {}, items: {} })

export function zoteroDocumentSource(store: Store, docId: string) {
  const s = store.setting<State>(STATE, emptyState())
  const file = Object.values(s.files).find((f) => f.docId === docId)
  if (!file) return undefined
  const active = Object.entries(s.links).filter(([, l]) => l.docId === docId)
  const keys = file.itemKeys ?? active.map(([key]) => key.split('/')[0])
  return {
    source: 'zotero',
    currentVersion: active.length > 0,
    items: [...new Set(keys)].map((key) => ({
      itemKey: key,
      title: s.items[key]?.title,
      doi: s.items[key]?.doi,
      date: s.items[key]?.date,
      zoteroUrl: s.items[key]?.url,
      sourceMissing: s.lastReport?.sourceMissing?.includes(key) ?? false,
    })),
  }
}

export class ZoteroSource {
  private seq = 0
  private session?: string
  private initialized = false
  constructor(
    private fetcher: typeof fetch = fetch,
    private port = DEFAULT_ZOTERO_MCP_PORT,
    private storageDir = '',
  ) {}
  private async rpc(method: string, params: unknown) {
    const id = ++this.seq
    const endpoint = `http://127.0.0.1:${this.port}/mcp`
    let response: Response
    try {
      response = await this.fetcher(endpoint, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(60000),
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
          ...(this.session ? { 'Mcp-Session-Id': this.session } : {}),
        },
        body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
      })
    } catch {
      throw new AppError(
        'ZOTERO_UNAVAILABLE',
        `无法连接 Zotero MCP（${endpoint}），请确认 Zotero 已打开且本地 MCP 插件监听在端口 ${this.port}`,
        503,
      )
    }
    if (!response.ok)
      throw new AppError(
        'ZOTERO_UNAVAILABLE',
        `Zotero MCP 无法连接（${endpoint}，HTTP ${response.status}），请打开 Zotero`,
        503,
      )
    this.session = response.headers.get('Mcp-Session-Id') ?? this.session
    const raw = await response.text()
    const payload = raw.trim().startsWith('{')
      ? JSON.parse(raw)
      : raw
          .split('\n')
          .filter((s) => s.startsWith('data:'))
          .map((s) => JSON.parse(s.slice(5)))
          .find((p) => p.id === id)
    if (!payload || payload.error) throw new AppError('ZOTERO_ERROR', 'Zotero 返回错误，请重新预览', 502)
    return payload.result
  }
  async call(name: string, args: unknown): Promise<any> {
    if (!this.initialized) {
      await this.rpc('initialize', {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'literature-zotero-sync', version: '1.0' },
      })
      this.initialized = true
    }
    const result = await this.rpc('tools/call', { name, arguments: args })
    if (result.isError) throw new AppError('ZOTERO_ERROR', 'Zotero 查询失败：' + name, 502)
    const value =
      result.structuredContent ?? JSON.parse(result.content.find((c: any) => c.type === 'text').text)
    if (value?.error || value?.success === false)
      throw new AppError('ZOTERO_ERROR', 'Zotero 查询失败：' + name, 502)
    return value
  }
  async snapshot(): Promise<Source> {
    const collections: Collection[] = []
    const walk = (nodes: any[], parent: string | null) => {
      for (const n of nodes) {
        collections.push({ key: n.key, name: n.name, parent })
        walk(n.subcollections ?? [], n.key)
      }
    }
    walk(await this.call('get_collections', { libraryID: 1, recursive: true }), null)
    const rows: any[] = []
    let offset = 0
    for (;;) {
      const page = await this.call('search_library', {
        libraryID: 1,
        includeAttachments: 'true',
        mode: 'complete',
        limit: 500,
        offset,
      })
      if (!Array.isArray(page.results) || !page.pagination)
        throw new AppError('ZOTERO_INCOMPLETE', 'Zotero 清单不完整', 502)
      rows.push(...page.results)
      if (!page.pagination.hasMore) {
        if (rows.length !== page.pagination.total)
          throw new AppError('ZOTERO_CHANGED', 'Zotero 正在变化，请完成整理后重新预览', 409)
        break
      }
      if (!page.results.length) throw new AppError('ZOTERO_INCOMPLETE', 'Zotero 分页中断', 502)
      offset += page.results.length
    }
    const children = new Set(rows.flatMap((r) => (r.attachments ?? []).map((a: any) => a.key)))
    const items: SourceItem[] = []
    for (const row of rows.filter((r) => !children.has(r.key)).sort((a, b) => a.key.localeCompare(b.key))) {
      const d = await this.call('get_item_details', { libraryID: 1, itemKey: row.key, mode: 'complete' })
      const api = d.apiJSON
      if (!api || !Array.isArray(api.collections))
        throw new AppError('ZOTERO_INCOMPLETE', '缺少条目分类信息：' + row.key, 502)
      const attachments = d.itemType === 'attachment' ? [{ ...api, key: row.key }] : (d.attachments ?? [])
      items.push({
        key: row.key,
        title: d.title || row.key,
        authors: (d.creators ?? [])
          .map((c: any) => c.name || [c.firstName, c.lastName].filter(Boolean).join(' '))
          .join(', '),
        collections: api.collections.filter((k: string) => collections.some((c) => c.key === k)).sort(),
        version: api.version,
        doi: d.DOI,
        date: d.date,
        url: d.zoteroUrl,
        files: attachments.map((a: any) => ({
          key: a.key,
          name: a.filename || a.title || a.key,
          path:
            a.path ||
            (['imported_file', 'imported_url'].includes(a.linkMode) && a.filename
              ? join(
                  this.storageDir || process.env.LITERATURE_ZOTERO_STORAGE || join(homedir(), 'Zotero/storage'),
                  a.key,
                  a.filename,
                )
              : undefined),
          type: a.contentType,
        })),
      })
    }
    return { collections, items }
  }
}

export class ZoteroSync {
  private busy = false
  private previewPlan?: {
    id: string
    at: number
    revision: number
    fingerprint: string
    source: Source
    files: Candidate[]
    issues: Issue[]
    summary: any
  }
  private customSource?: () => Promise<Source>
  private customStorageRoot?: string
  constructor(
    readonly store: Store,
    readonly files: Files,
    readonly queue: ImportQueue,
    source?: () => Promise<Source>,
    storageRoot?: string,
  ) {
    this.customSource = source
    this.customStorageRoot = storageRoot
  }
  private get storageRoot(): string {
    if (this.customStorageRoot) return this.customStorageRoot
    const cfg = this.store.setting<ZoteroSettings>('zotero', defaultZoteroSettings)
    return cfg.storageDir || process.env.LITERATURE_ZOTERO_STORAGE || join(homedir(), 'Zotero/storage')
  }
  private source(): Promise<Source> {
    if (this.customSource) return this.customSource()
    const cfg = this.store.setting<ZoteroSettings>('zotero', defaultZoteroSettings)
    return new ZoteroSource(fetch, cfg.port || DEFAULT_ZOTERO_MCP_PORT, cfg.storageDir || '').snapshot()
  }
  state() {
    return this.store.setting<State>(STATE, emptyState())
  }
  private rootLabel(s: State = this.state()): string {
    if (s.rootId) {
      const existing = this.store.folders().find((f) => f.id === s.rootId)
      if (existing) return existing.name
    }
    return DEFAULT_ZOTERO_ROOT_NAME
  }
  status() {
    const s = this.state()
    const cfg = this.store.setting<ZoteroSettings>('zotero', defaultZoteroSettings)
    const port = cfg.port || DEFAULT_ZOTERO_MCP_PORT
    return {
      busy: this.busy,
      initialized: !!s.rootId,
      rootId: s.rootId,
      setId: s.setId,
      lastReport: s.lastReport,
      source: 'Zotero 个人文献库',
      scope: this.rootLabel(s),
      mcpEndpoint: `http://127.0.0.1:${port}/mcp`,
      port,
      storageDir: this.storageRoot,
      parseStates: Object.values(s.files).reduce((counts: Record<string, number>, f) => {
        const d = this.store.get<{ state: string }>('SELECT state FROM documents WHERE id=?', f.docId)
        if (d) counts[d.state] = (counts[d.state] ?? 0) + 1
        return counts
      }, {}),
    }
  }
  private async scan() {
    const source = await this.source(),
      s = this.state(),
      issues: Issue[] = [],
      files = new Map<string, Candidate>()
    const root = await realpath(this.storageRoot)
    const keys = new Set<string>()
    for (const c of source.collections) {
      if (!c.key || keys.has(c.key)) throw new AppError('INVALID_SOURCE', 'Zotero 分类键重复或缺失')
      keys.add(c.key)
      const seen = new Set([c.key])
      let parent = c.parent
      while (parent) {
        if (seen.has(parent)) throw new AppError('INVALID_SOURCE', 'Zotero 分类存在循环')
        seen.add(parent)
        const p = source.collections.find((n) => n.key === parent)
        if (!p) throw new AppError('INVALID_SOURCE', 'Zotero 分类父节点缺失')
        parent = p.parent
      }
    }
    for (const item of source.items) {
      if (!item.files.length)
        issues.push({ itemKey: item.key, title: item.title, reason: '只有元数据，没有附件' })
      for (const a of item.files) {
        const issue = (reason: string) =>
          issues.push({ itemKey: item.key, title: item.title, file: a.name, reason })
        const suffix = extname(a.name).toLowerCase()
        const format =
          suffix === '.pdf' || (!suffix && a.type === 'application/pdf')
            ? 'pdf'
            : suffix === '.epub' || (!suffix && a.type === 'application/epub+zip')
              ? 'epub'
              : null
        if (!format) {
          issue('格式暂不支持：' + (suffix || a.type || '未知'))
          continue
        }
        if (!a.path) {
          issue('没有可访问的本地附件路径')
          continue
        }
        let path: string, size: number, hash: string
        try {
          path = await realpath(a.path)
          const rel = relative(root, path)
          if (!rel || rel.startsWith('..') || isAbsolute(rel)) {
            issue('附件位于 Zotero storage 之外，本次不读取')
            continue
          }
          const info = await stat(path)
          if (!info.isFile() || !info.size || info.size > 512 * 1024 ** 2) {
            issue('文件为空、不是普通文件或超过 512 MiB')
            continue
          }
          size = info.size
          const f = await open(path, 'r'),
            prefix = Buffer.alloc(5)
          try {
            await f.read(prefix, 0, 5, 0)
          } finally {
            await f.close()
          }
          if (
            !(format === 'pdf' ? prefix.toString() === '%PDF-' : prefix.subarray(0, 2).toString() === 'PK')
          ) {
            issue('文件内容与格式不符')
            continue
          }
          const h = createHash('sha256')
          for await (const part of createReadStream(path)) h.update(part)
          hash = h.digest('hex')
        } catch {
          issue('本地附件缺失或无法读取')
          continue
        }
        const existing = this.store.get<{ id: string }>('SELECT id FROM documents WHERE hash=?', hash)
        if (existing && s.files[hash]?.docId !== existing.id) {
          issue('与其他来源文件相同，保留独立性，暂不导入')
          continue
        }
        if (!files.has(hash))
          files.set(hash, {
            hash,
            path,
            size,
            format,
            name: basename(a.name) + (suffix ? '' : '.' + format),
            sources: [],
          })
        files
          .get(hash)!
          .sources.push({
            itemKey: item.key,
            attachmentKey: a.key,
            title:
              item.files.filter((f) => f.type === 'application/pdf' || /\.(pdf|epub)$/i.test(f.name)).length >
              1
                ? item.title + '〔' + a.name + '〕'
                : item.title,
            authors: item.authors,
            collections: item.collections,
          })
      }
    }
    const list = [...files.values()].sort((a, b) => a.hash.localeCompare(b.hash))
    const fingerprint = digest({ source, files: list.map(({ path, ...f }) => f), issues })
    return { source, files: list, issues, fingerprint }
  }
  async preview() {
    if (this.busy) throw new AppError('SYNC_BUSY', 'Zotero 同步正在执行', 409)
    this.busy = true
    try {
      const scan = await this.scan(),
        state = this.state()
      const newFiles = scan.files.filter((f) => !state.files[f.hash])
      const summary = {
        items: scan.source.items.length,
        files: scan.files.length,
        newFiles: newFiles.length,
        newPdf: newFiles.filter((f) => f.format === 'pdf').length,
        bytes: newFiles.reduce((n, f) => n + f.size, 0),
        existingFiles: scan.files.length - newFiles.length,
        metadataOnly: scan.files.filter((f) => {
          const old = state.files[f.hash]
          const src = f.sources[0]
          return (
            old &&
            (old.title !== src.title ||
              old.authors !== src.authors ||
              digest(f.sources.flatMap((a) => a.collections).sort()) !==
                digest(
                  old.managedFolders
                    .map((id) => Object.entries(state.collections).find(([, c]) => c.id === id)?.[0])
                    .filter(Boolean)
                    .sort(),
                ))
          )
        }).length,
        missingSourceItems: Object.keys(state.items).filter(
          (k) => !scan.source.items.some((i) => i.key === k),
        ).length,
        newCollections: scan.source.collections.filter((c) => !state.collections[c.key]).length,
        changedCollections: scan.source.collections.filter((c) => {
          const old = state.collections[c.key]
          return old && (old.name !== c.name || old.parent !== c.parent)
        }).length,
      }
      this.previewPlan = { ...scan, id: randomUUID(), at: Date.now(), revision: state.revision, summary }
      return {
        previewId: this.previewPlan.id,
        summary,
        issues: scan.issues,
        collections: scan.source.collections,
        existingLibraryUnchanged: true,
        policy: [
          `仅维护「${this.rootLabel()}」分支，保留 Zotero 原分类名称与层级`,
          '同文件只解析一次；标题或分类变化不重新解析',
          '旧版本和来源消失的文件保留，人工书单与其他分类保留',
          'PDF 使用已有 MinerU 云端串行队列；失败在导入任务中显示',
        ],
      }
    } finally {
      this.busy = false
    }
  }
  private persist(s: State) {
    this.store.setSetting(STATE, s)
  }
  private assertOwned(s: State) {
    if (!s.rootId) return
    const root = this.store.folder(s.rootId)
    if (root.created_by !== ACTOR || root.parent_id !== null)
      throw new AppError('SYNC_SCOPE_CHANGED', 'Zotero 同步根目录已改变，请先核对', 409)
    for (const c of Object.values(s.collections)) {
      const f = this.store.folder(c.id)
      let parent = f.parent_id
      const seen = new Set<string>()
      while (parent && parent !== s.rootId) {
        if (seen.has(parent)) throw new AppError('SYNC_SCOPE_CHANGED', '分类循环', 409)
        seen.add(parent)
        parent = this.store.folder(parent).parent_id
      }
      if (f.created_by !== ACTOR || parent !== s.rootId)
        throw new AppError('SYNC_SCOPE_CHANGED', '同步分类被移出 Zotero 分支，请先核对', 409)
    }
  }
  async sync(previewId: string, allowCloud: boolean) {
    if (this.busy) throw new AppError('SYNC_BUSY', 'Zotero 同步正在执行', 409)
    const p = this.previewPlan,
      s = this.state()
    if (!p || p.id !== previewId || Date.now() - p.at > 15 * 60000 || p.revision !== s.revision)
      throw new AppError('STALE_PREVIEW', '请重新预览 Zotero 增量', 409)
    if (p.summary.newPdf && !allowCloud)
      throw new AppError('CLOUD_CONFIRMATION', '需要确认新 PDF 使用 MinerU 云端解析', 409)
    if (p.summary.newPdf && !this.store.setting('mineru', defaultMineru).token)
      throw new AppError('MINERU_TOKEN_MISSING', '请先在设置填写 MinerU Token', 409)
    this.busy = true
    try {
      this.assertOwned(s)
      const fresh = await this.scan()
      if (fresh.fingerprint !== p.fingerprint)
        throw new AppError('SOURCE_CHANGED', 'Zotero 或附件已变化，请重新预览', 409)
      if (!s.rootId) {
        if (this.store.folders().some((f) => f.name === DEFAULT_ZOTERO_ROOT_NAME && f.parent_id === null))
          throw new AppError('ROOT_CONFLICT', '已有同名 Zotero 目录，不能自动接管，请先核对', 409)
        s.rootId = this.store.createFolder(DEFAULT_ZOTERO_ROOT_NAME, null, ACTOR).id
        this.persist(s)
      }
      const liveCollections = new Set(p.source.collections.map((c) => c.key))
      const ensure = (key: string): string => {
        const c = p.source.collections.find((c) => c.key === key)!
        const parent = c.parent ? ensure(c.parent) : s.rootId!
        const mapped = s.collections[key]
        if (!mapped) {
          // Zotero 的分类 key 可能被修复/更换，或上一次同步中断后留下目录却没留下映射。
          // 这时直接接管那个已存在的同名目录，而不是让整次同步因为重名而中止。
          // 只接管同步器自己创建的目录，且该目录不能被任何“仍存在于 Zotero”的分类占用。
          const claimed = new Set(
            Object.entries(s.collections)
              .filter(([k]) => liveCollections.has(k))
              .map(([, v]) => v.id),
          )
          const existing = this.store
            .folders()
            .find(
              (f) =>
                f.parent_id === parent &&
                f.name === c.name &&
                f.created_by === ACTOR &&
                !claimed.has(f.id),
            )
          if (existing) {
            s.collections[key] = { id: existing.id, name: c.name, parent: c.parent }
            this.persist(s)
            this.store.audit(ACTOR, 'adopt_collection', null, existing, c)
            return existing.id
          }
          try {
            const f = this.store.createFolder(c.name, parent, ACTOR)
            s.collections[key] = { id: f.id, name: c.name, parent: c.parent }
            this.persist(s)
            return f.id
          } catch (e) {
            if (e instanceof AppError && e.code === 'CONFLICT')
              throw new AppError(
                'COLLECTION_CONFLICT',
                `Zotero 分类「${this.store.folderPath(parent)} / ${c.name}」与该位置已有分类同名，请先改名或移动其中一个`,
                409,
              )
            throw e
          }
        }
        const f = this.store.folder(mapped.id)
        if (f.name !== c.name || f.parent_id !== parent) {
          this.store.run(
            'UPDATE folders SET name=?,parent_id=?,version=version+1 WHERE id=?',
            c.name,
            parent,
            f.id,
          )
          this.store.bumpTaxonomy()
          this.store.audit(ACTOR, 'sync_collection', null, f, c)
          s.collections[key] = { id: f.id, name: c.name, parent: c.parent }
          this.persist(s)
        }
        return mapped.id
      }
      p.source.collections.forEach((c) => ensure(c.key))
      const report: any = {
        at: Date.now(),
        received: 0,
        reused: 0,
        updated: 0,
        issues: [...p.issues],
        documents: [],
        sourceItems: p.source.items.length,
      }
      const links: State['links'] = {}
      for (const f of p.files) {
        try {
          let mapping = s.files[f.hash]
          if (!mapping) {
            // Recheck before committing: an ordinary browser import could have
            // created the same file since the preview. Never adopt that record.
            if (this.store.get('SELECT id FROM documents WHERE hash=?', f.hash))
              throw new Error('其他来源刚导入同一文件，跳过以避免合并')
            const received = await this.files.receive(createReadStream(f.path), 512 * 1024 ** 2)
            if (received.hash !== f.hash) {
              await received.discard()
              throw new Error('文件在导入期间发生变化，请重新预览')
            }
            await received.commit()
            // Save document + ownership in one transaction, including its queue
            // record, so a restart can never misidentify an imported file.
            const docId = 'doc_' + randomUUID().replaceAll('-', '')
            const jobId = 'job_' + randomUUID().replaceAll('-', '')
            const now = Date.now(),
              src = f.sources[0]
            mapping = { docId, title: src.title.slice(0, 300), authors: src.authors, managedFolders: [] }
            this.store.transaction(() => {
              this.store.run(
                'INSERT INTO documents(id,title,filename,format,hash,folder_id,state,version,created_at,authors) VALUES (?,?,?,?,?,NULL,?,2,?,?)',
                docId,
                mapping!.title,
                f.name,
                f.format,
                f.hash,
                'queued',
                now,
                src.authors,
              )
              this.store.saveJob({
                id: jobId,
                documentId: docId,
                format: f.format,
                state: 'queued',
                stage: '等待解析',
                createdAt: now,
                updatedAt: now,
              })
              s.files[f.hash] = mapping!
              this.persist(s)
              this.store.audit(ACTOR, 'import_zotero_file', docId, null, {
                hash: f.hash,
                sources: f.sources.map((a) => a.itemKey),
              })
            })
            report.received++
          } else report.reused++
          const current = this.store.document(mapping.docId),
            src = f.sources[0]
          const target = [
            ...new Set(
              f.sources
                .flatMap((a) => a.collections)
                .map((k) => s.collections[k]?.id)
                .filter((id): id is string => !!id),
            ),
          ]
          if (!target.length) target.push(s.rootId!)
          const folderIds = [
            ...new Set([
              ...current.folder_ids.filter((id) => !mapping.managedFolders.includes(id)),
              ...target,
            ]),
          ]
          const title = src.title.slice(0, 300)
          if (current.title !== title) this.store.rename(current.id, title, current.version, ACTOR)
          // Store public edit helpers own their transaction; call them separately.
          if (current.authors !== src.authors)
            this.store.run(
              'UPDATE documents SET authors=?,version=version+1 WHERE id=?',
              src.authors,
              current.id,
            )
          if (digest([...current.folder_ids].sort()) !== digest([...folderIds].sort())) {
            this.store.changeDocumentFolders([current.id], folderIds, 'replace')
            report.updated++
          }
          mapping.title = title
          mapping.authors = src.authors
          mapping.managedFolders = target
          mapping.itemKeys = [...new Set(f.sources.map((a) => a.itemKey))]
          for (const a of f.sources)
            links[a.itemKey + '/' + a.attachmentKey] = { hash: f.hash, docId: current.id }
          this.persist(s)
          report.documents.push({
            documentRef: current.id,
            title,
            sourceItems: f.sources.map((a) => a.itemKey),
          })
        } catch (e) {
          report.issues.push({
            title: f.sources[0].title,
            reason: e instanceof Error ? e.message : '导入失败',
          })
        }
      }
      report.sourceMissing = Object.keys(s.items).filter((k) => !p.source.items.some((i) => i.key === k))
      const sourceFileKeys = new Set(p.source.items.flatMap((i) => i.files.map((f) => i.key + '/' + f.key)))
      report.removedAttachments = Object.keys(s.links).filter((key) => !sourceFileKeys.has(key))
      report.previousVersions = Object.entries(s.links)
        .filter(([key, old]) => links[key] && links[key].hash !== old.hash)
        .map(([sourceKey, old]) => ({
          sourceKey,
          previousDocumentRef: old.docId,
          currentDocumentRef: links[sourceKey].docId,
        }))
      // Failed files keep their previous link. Source deletion never deletes data.
      s.links = { ...s.links, ...links }
      const activeIds = [...new Set(Object.values(links).map((l) => l.docId))]
      if (!s.setId) {
        s.setId = this.store.saveSet(null, 'Zotero 文献', activeIds).id
        this.persist(s)
      } else {
        const set = this.store.getSet(s.setId)
        // Never remove manually-added members or old versions from existing sets.
        const members = [...new Set([...set.documentIds, ...activeIds])]
        if (members.length !== set.documentIds.length)
          this.store.saveSet(s.setId, set.name, members, set.folder_id)
      }
      s.items = { ...s.items, ...Object.fromEntries(p.source.items.map(({ files, ...i }) => [i.key, i])) }
      s.revision++
      s.lastReport = report
      this.persist(s)
      await mkdir(join(this.store.root, 'zotero-reports'), { recursive: true, mode: 0o700 })
      await writeFile(
        join(this.store.root, 'zotero-reports', report.at + '.json'),
        JSON.stringify(report, null, 2),
        { mode: 0o600 },
      )
      this.previewPlan = undefined
      this.queue.wake()
      return { ...report, setRef: s.setId, rootRef: s.rootId }
    } finally {
      this.busy = false
    }
  }

  async close() {
    while (this.busy) await new Promise((resolve) => setTimeout(resolve, 100))
  }
}
