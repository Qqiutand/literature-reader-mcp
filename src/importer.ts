import { createReadStream, createWriteStream } from 'node:fs'
import { mkdir, rename, rm, readFile, writeFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { createHash, randomBytes } from 'node:crypto'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { PDFDocument } from 'pdf-lib'
import { Store, defaultMineru } from './store.ts'
import { AppError, type Job, type MineruSettings } from './types.ts'
import { normalizeEpub } from './vendor/dsh/study/epub.ts'
import { normalizeArchive } from './vendor/dsh/mineru/normalizer.ts'
import { canonicalizeBlockDrafts, type NormalizedDocument } from './vendor/dsh/extraction/canonicalizer.ts'
import type { BlobKey } from './vendor/dsh/study/blob-store.ts'

export const archiveLimits = {
  maxArchiveBytes: 512 * 1024 ** 2,
  maxUncompressedBytes: 1024 * 1024 ** 2,
  maxArchiveEntries: 30000,
  maxEntryBytes: 128 * 1024 ** 2,
}
export class Files {
  constructor(readonly root: string) {}
  async init() {
    for (const d of ['originals', 'attachments', 'assets', 'covers', 'pages', 'jobs', 'tmp'])
      await mkdir(join(this.root, d), { recursive: true, mode: 0o700 })
  }
  original(hash: string) {
    if (!/^[a-f0-9]{64}$/.test(hash)) throw new Error('Invalid hash')
    return join(this.root, 'originals', hash)
  }
  cover(hash: string) {
    if (!/^[a-f0-9]{64}$/.test(hash)) throw new Error('Invalid hash')
    return join(this.root, 'covers', hash)
  }
  pageDir(hash: string) {
    if (!/^[a-f0-9]{64}$/.test(hash)) throw new Error('Invalid hash')
    return join(this.root, 'pages', hash)
  }
  pageImage(hash: string, page: number) {
    if (!Number.isInteger(page) || page < 1 || page > 20000) throw new Error('Invalid page')
    return join(this.pageDir(hash), `p-${page}.jpg`)
  }
  attachment(hash: string) {
    if (!/^[a-f0-9]{64}$/.test(hash)) throw new Error('Invalid hash')
    return join(this.root, 'attachments', hash)
  }
  job(id: string, name: string) {
    if (!/^job_[\w-]+$/.test(id) || !/^[-\w.]+$/.test(name)) throw new Error('Invalid job path')
    return join(this.root, 'jobs', id, name)
  }
  async asset(bytes: Uint8Array): Promise<BlobKey> {
    const h = createHash('sha256').update(bytes).digest('hex')
    await writeFile(join(this.root, 'assets', h), bytes, { mode: 0o600 })
    return `sha256/${h}`
  }
  async receive(stream: Readable, maxBytes: number) {
    const tmp = join(this.root, 'tmp', randomBytes(16).toString('hex'))
    let size = 0
    const hash = createHash('sha256')
    let prefix = Buffer.alloc(0)
    const meter = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        size += chunk.length
        if (size > maxBytes) {
          callback(
            new AppError('FILE_TOO_LARGE', `文件超过 ${Math.round(maxBytes / 1024 ** 2)} MiB 上传限制`, 413),
          )
          return
        }
        hash.update(chunk)
        if (prefix.length < 16) prefix = Buffer.concat([prefix, chunk.subarray(0, 16 - prefix.length)])
        callback(null, chunk)
      },
    })
    try {
      await pipeline(stream, meter, createWriteStream(tmp, { mode: 0o600 }))
      const digest = hash.digest('hex')
      return {
        tmp,
        hash: digest,
        size,
        prefix,
        commit: async (kind: 'original' | 'attachment' = 'original') => {
          await rename(tmp, kind === 'attachment' ? this.attachment(digest) : this.original(digest))
        },
        discard: () => rm(tmp, { force: true }),
      }
    } catch (e) {
      await rm(tmp, { force: true })
      throw e
    }
  }
}
class TransientError extends Error {}
function safeEndpoint(raw: string, providerOrigin?: string): URL {
  const u = new URL(raw)
  if (u.username || u.password || u.hash) throw new AppError('INVALID_URL', '服务 URL 不允许包含凭据或片段')
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname)
  if (
    u.protocol !== 'https:' &&
    !(u.protocol === 'http:' && local && (!providerOrigin || u.origin === providerOrigin))
  )
    throw new AppError('INVALID_URL', 'MinerU 需要 HTTPS，或同机的 HTTP 测试端点')
  return u
}
export function validateMineru(config: MineruSettings) {
  const u = safeEndpoint(config.baseUrl)
  if (u.pathname !== '/' || u.search)
    throw new AppError('INVALID_URL', 'MinerU 地址应为服务源地址，不含接口路径')
  return { ...config, baseUrl: u.origin }
}

export class ImportQueue {
  private stopping = false
  private controller = new AbortController()
  private loops: Promise<void>[] = []
  private wakeCallbacks = new Set<() => void>()
  constructor(
    readonly store: Store,
    readonly files: Files,
    readonly fetcher: typeof fetch = fetch,
    readonly interval = 3000,
  ) {}
  start() {
    if (this.loops.length) return
    this.loops = ['pdf', 'epub'].map((f) => this.loop(f as 'pdf' | 'epub'))
  }
  async stop() {
    this.stopping = true
    this.controller.abort()
    this.wake()
    await Promise.allSettled(this.loops)
  }
  wake() {
    for (const f of this.wakeCallbacks) f()
  }
  private async wait(ms = this.interval) {
    if (this.stopping) return
    await new Promise<void>((resolve) => {
      const done = () => {
          clearTimeout(timer)
          this.wakeCallbacks.delete(done)
          resolve()
        },
        timer = setTimeout(done, ms)
      this.wakeCallbacks.add(done)
    })
  }
  retry(jobId: string, allowResubmit = false) {
    const job = this.store.jobs().find((j) => j.id === jobId)
    if (!job || !['failed', 'paused'].includes(job.state))
      throw new AppError('CONFLICT', '只能重试失败或暂停的任务', 409)
    if (job.stage === '提交状态不确定' && !allowResubmit)
      throw new AppError('CONFIRM_RESUBMIT', '上游提交结果不确定，重新提交可能产生重复解析，请明确确认', 409)
    if (job.parts && (job.state === 'failed' || allowResubmit)) {
      const p = job.parts[job.partIndex ?? 0]
      if (p) {
        delete p.batchId
        delete p.uploadUrl
        delete p.uploaded
        delete p.resultUrl
        delete p.submitting
      }
    }
    job.state = 'queued'
    job.stage = '等待重试'
    delete job.error
    this.store.saveJob(job)
    this.wake()
  }
  private async loop(format: 'pdf' | 'epub') {
    while (!this.stopping) {
      const settings = this.store.setting('mineru', defaultMineru)
      const candidates = this.store
        .jobs()
        .filter((j) => j.format === format && !['ready', 'failed'].includes(j.state))
      const job = candidates[0]
      if (!job || job.state === 'paused' || (format === 'pdf' && (settings.paused || !settings.token))) {
        await this.wait()
        continue
      }
      try {
        if (format === 'epub') await this.epub(job)
        else await this.pdf(job)
      } catch (e) {
        if (this.stopping) break
        const latest = this.store.jobs().find((j) => j.id === job.id) ?? job
        if (e instanceof TransientError) {
          latest.error = e.message
          latest.stage = '等待恢复连接（保留当前串行任务）'
          this.store.saveJob(latest)
          await this.wait(Math.max(this.interval, 10000))
          continue
        }
        latest.state = 'failed'
        latest.stage = '解析失败'
        latest.error = e instanceof AppError ? e.message : '解析失败，请检查文件格式或服务设置'
        this.store.saveJob(latest)
      }
    }
  }
  private progress(job: Job, state: string, stage: string) {
    job.state = state
    job.stage = stage
    delete job.error
    this.store.saveJob(job)
  }
  private async epub(job: Job) {
    this.progress(job, 'processing', '解析 EPUB')
    const d = this.store.document(job.documentId)
    const normalized = await normalizeEpub(this.files.original(d.hash), archiveLimits, (bytes) =>
      this.files.asset(bytes),
    )
    this.store.publish(d.id, normalized, normalized)
    this.progress(job, 'ready', '已完成')
  }
  async reindexEpub(docId: string) {
    const d = this.store.document(docId)
    if (d.format !== 'epub') throw new AppError('UNSUPPORTED_FORMAT', '仅支持对 EPUB 文献重建本地索引', 400)
    const normalized = await normalizeEpub(this.files.original(d.hash), archiveLimits, (bytes) =>
      this.files.asset(bytes),
    )
    this.store.publish(d.id, normalized, normalized)
    return this.store.document(d.id)
  }
  async reindexAllEpubs() {
    const epubs = this.store.listDocuments().filter((d) => d.format === 'epub')
    const reindexed: string[] = []
    const failed: { id: string; title: string; error: string }[] = []
    for (const d of epubs) {
      try {
        await this.reindexEpub(d.id)
        reindexed.push(d.id)
      } catch (e) {
        failed.push({ id: d.id, title: d.title, error: e instanceof Error ? e.message : '重建索引失败' })
      }
    }
    return { total: epubs.length, reindexed: reindexed.length, failed }
  }
  private async request(url: string, init: RequestInit = {}, providerOrigin?: string): Promise<Response> {
    safeEndpoint(url, providerOrigin)
    try {
      const r = await this.fetcher(url, {
        ...init,
        redirect: 'error',
        signal: AbortSignal.any([this.controller.signal, AbortSignal.timeout(120000)]),
      })
      if (r.status === 429 || r.status >= 500)
        throw new TransientError(`MinerU 暂时不可用（HTTP ${r.status}），稍后继续`)
      if (!r.ok) throw new AppError('PROVIDER_ERROR', `MinerU 请求失败（HTTP ${r.status}）`)
      return r
    } catch (e) {
      if (e instanceof AppError || e instanceof TransientError) throw e
      throw new TransientError('连接中断或超时，稍后继续已有任务')
    }
  }
  private async json(config: MineruSettings, path: string, body?: unknown) {
    const r = await this.request(config.baseUrl + path, {
      method: body ? 'POST' : 'GET',
      headers: { Authorization: `Bearer ${config.token}`, 'Content-Type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
    })
    const bytes = await boundedBody(r, 2 * 1024 ** 2)
    let data: any
    try {
      data = JSON.parse(bytes.toString())
    } catch {
      throw new TransientError('MinerU 返回无效响应，稍后重新查询')
    }
    if (data.code !== 0)
      throw new AppError(
        'PROVIDER_ERROR',
        `MinerU 拒绝请求（错误码 ${String(data.code).slice(0, 30)}），请检查 Token、配额或文件限制`,
      )
    if (!data.data) throw new TransientError('MinerU 缺少任务信息')
    return data.data
  }
  private async prepare(job: Job, config: MineruSettings) {
    this.progress(job, 'processing', '拆分 PDF')
    await mkdir(join(this.files.root, 'jobs', job.id), { recursive: true, mode: 0o700 })
    const d = this.store.document(job.documentId)
    let pdf: PDFDocument
    try {
      pdf = await PDFDocument.load(await readFile(this.files.original(d.hash)))
    } catch {
      throw new AppError('PDF_INVALID', 'PDF 无法打开，可能已加密或损坏')
    }
    job.parts = []
    let start = 0
    while (start < pdf.getPageCount()) {
      let count = Math.min(config.pagesPerTask, pdf.getPageCount() - start),
        bytes: Uint8Array
      for (;;) {
        const part = await PDFDocument.create()
        const pages = await part.copyPages(
          pdf,
          Array.from({ length: count }, (_, i) => start + i),
        )
        pages.forEach((p) => part.addPage(p))
        bytes = await part.save()
        if (bytes.length <= 190 * 1024 ** 2) break
        if (count === 1) throw new AppError('PDF_PAGE_TOO_LARGE', '单页 PDF 已超过 MinerU 文件大小限制')
        count = Math.max(1, Math.floor(count / 2))
      }
      const path = this.files.job(job.id, `part-${job.parts.length}.pdf`)
      await writeFile(path, bytes, { mode: 0o600 })
      job.parts.push({ path, pageOffset: start, pageCount: count })
      start += count
    }
    job.partIndex = 0
    job.provider = { ...config, token: '' }
    this.store.saveJob(job)
  }
  private async pdf(job: Job) {
    const current = this.store.setting('mineru', defaultMineru)
    const config = job.provider ? { ...job.provider, token: current.token } : current
    if (current.baseUrl !== config.baseUrl) {
      job.state = 'paused'
      job.stage = '服务地址已变化'
      job.error = '请恢复原 MinerU 服务地址后继续，以免重复提交'
      this.store.saveJob(job)
      return
    }
    if (!job.parts) await this.prepare(job, config)
    const part = job.parts![job.partIndex ?? 0]
    if (!part) {
      const drafts: any[] = []
      const assets = new Map<string, BlobKey>()
      for (let i = 0; i < job.parts!.length; i++) {
        const data = JSON.parse(await readFile(this.files.job(job.id, `normalized-${i}.json`), 'utf8'))
        for (const block of data.blocks)
          drafts.push({
            ...block,
            page: block.page > 0 ? block.page + job.parts![i].pageOffset : 0,
            providerPageIndex:
              block.providerPageIndex >= 0 ? block.providerPageIndex + job.parts![i].pageOffset : -1,
            headingLevel: block.type === 'title' ? block.headingPath.length + 1 : undefined,
          })
        for (const [k, v] of data.assets) assets.set(`${i}/${k}`, v)
      }
      this.store.publish(job.documentId, canonicalizeBlockDrafts(drafts, assets))
      this.progress(job, 'ready', '已完成')
      return
    }
    if (part.normalized) {
      job.partIndex = (job.partIndex ?? 0) + 1
      this.store.saveJob(job)
      return
    }
    const description = `${(job.partIndex ?? 0) + 1}/${job.parts!.length}`
    if (!part.batchId) {
      if (part.submitting) {
        job.state = 'paused'
        job.stage = '提交状态不确定'
        job.error = '上次提交未取得任务编号。为避免自动重复计费，需在任务列表明确确认重新提交'
        this.store.saveJob(job)
        return
      }
      part.submitting = true
      this.progress(job, 'processing', `提交 PDF 分段 ${description}`)
      let data: any
      try {
        data = await this.json(config, '/api/v4/file-urls/batch', {
          files: [
            {
              name: `${job.id}-${job.partIndex ?? 0}.pdf`,
              data_id: `${job.id}-${job.partIndex ?? 0}`,
              is_ocr: config.ocr,
            },
          ],
          model_version: config.model,
          language: config.language,
          enable_table: config.tables,
          enable_formula: config.formulas,
        })
      } catch (e) {
        if (e instanceof TransientError) {
          job.state = 'paused'
          job.stage = '提交状态不确定'
          job.error = '提交响应丢失，未自动重新提交；请检查 MinerU 后确认重试'
          this.store.saveJob(job)
          return
        }
        part.submitting = false
        throw e
      }
      const upload =
        typeof data.file_urls?.[0] === 'string' ? data.file_urls[0] : data.file_urls?.[0]?.upload_url
      if (typeof data.batch_id !== 'string' || typeof upload !== 'string') {
        job.state = 'paused'
        job.stage = '提交状态不确定'
        job.error = 'MinerU 未返回可用的任务编号和上传地址'
        this.store.saveJob(job)
        return
      }
      part.batchId = data.batch_id
      part.uploadUrl = upload
      part.submitting = false
      this.store.saveJob(job)
    }
    if (!part.uploaded) {
      this.progress(job, 'processing', `上传 PDF 分段 ${description}`)
      const size = (await stat(part.path)).size
      await this.request(
        part.uploadUrl!,
        {
          method: 'PUT',
          headers: { 'Content-Length': String(size) },
          body: Readable.toWeb(createReadStream(part.path)) as any,
          duplex: 'half',
        } as RequestInit,
        config.baseUrl,
      )
      part.uploaded = true
      delete part.uploadUrl
      this.store.saveJob(job)
    }
    if (!part.resultUrl) {
      this.progress(job, 'processing', `MinerU 正在分析 ${description}`)
      const data = await this.json(
        config,
        `/api/v4/extract-results/batch/${encodeURIComponent(part.batchId!)}`,
      )
      const result = data.extract_result?.[0]
      if (!result) {
        await this.wait()
        return
      }
      if (result.state === 'failed')
        throw new AppError('MINERU_FAILED', 'MinerU 解析失败，请检查 PDF 或调整解析选项后重试')
      if (result.state !== 'done') {
        await this.wait()
        return
      }
      if (typeof result.full_zip_url !== 'string') throw new TransientError('MinerU 结果尚未提供下载地址')
      part.resultUrl = result.full_zip_url
      this.store.saveJob(job)
    }
    this.progress(job, 'processing', `保存解析结果 ${description}`)
    const archive = this.files.job(job.id, `result-${job.partIndex ?? 0}.zip`)
    let exists = false
    try {
      exists = (await stat(archive)).size > 0
    } catch {}
    if (!exists) {
      const response = await this.request(part.resultUrl!, {}, config.baseUrl)
      await saveResponse(response, archive, archiveLimits.maxArchiveBytes)
    }
    const normalized = await normalizeArchive(archive, archiveLimits, (bytes) => this.files.asset(bytes))
    await writeFile(
      this.files.job(job.id, `normalized-${job.partIndex ?? 0}.json`),
      JSON.stringify({ ...normalized, assets: [...normalized.assets] }),
      { mode: 0o600 },
    )
    part.normalized = true
    this.store.saveJob(job)
  }
}
export async function boundedBody(response: Response, limit: number) {
  if (!response.body) throw new AppError('EMPTY_BODY', '响应内容为空')
  const chunks: Buffer[] = []
  let count = 0
  for await (const bytes of Readable.fromWeb(response.body as any)) {
    count += bytes.length
    if (count > limit) throw new AppError('RESULT_TOO_LARGE', '服务响应超过大小限制')
    chunks.push(Buffer.from(bytes))
  }
  return Buffer.concat(chunks)
}
async function saveResponse(response: Response, path: string, limit: number) {
  if (!response.body) throw new AppError('EMPTY_BODY', '解析结果为空')
  let size = 0
  const tmp = path + '.tmp'
  const meter = new Transform({
    transform(chunk: Buffer, _e, cb) {
      size += chunk.length
      cb(size > limit ? new AppError('RESULT_TOO_LARGE', '解析 ZIP 超出大小限制') : null, chunk)
    },
  })
  try {
    await pipeline(Readable.fromWeb(response.body as any), meter, createWriteStream(tmp, { mode: 0o600 }))
    await rename(tmp, path)
  } catch (e) {
    await rm(tmp, { force: true })
    throw e
  }
}
