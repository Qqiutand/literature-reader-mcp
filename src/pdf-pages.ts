import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { access, mkdir, readFile, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { PDFDocument } from 'pdf-lib'
import type { Files } from './importer.ts'

const execFileAsync = promisify(execFile)
const MAX_RENDER_CONCURRENCY = 3
const MAX_META_CACHE = 1000

export interface PdfMeta {
  pageCount: number
  aspectRatio: number
}

interface Waiter {
  resolve: (release: (() => void) | null) => void
  cleanup: () => void
}

let activeJobs = 0
const waitQueue: Waiter[] = []

function releaseSlot() {
  activeJobs = Math.max(0, activeJobs - 1)
  while (waitQueue.length > 0 && activeJobs < MAX_RENDER_CONCURRENCY) {
    const next = waitQueue.shift()!
    next.cleanup()
    activeJobs++
    next.resolve(releaseSlot)
  }
}

function acquireSlot(signal?: AbortSignal): Promise<(() => void) | null> {
  if (signal?.aborted) return Promise.resolve(null)
  if (activeJobs < MAX_RENDER_CONCURRENCY) {
    activeJobs++
    return Promise.resolve(releaseSlot)
  }
  return new Promise<(() => void) | null>((resolve) => {
    const waiter: Waiter = {
      resolve,
      cleanup: () => {
        if (signal) signal.removeEventListener('abort', onAbort)
      },
    }
    const onAbort = () => {
      const idx = waitQueue.indexOf(waiter)
      if (idx >= 0) waitQueue.splice(idx, 1)
      waiter.cleanup()
      resolve(null)
    }
    if (signal) signal.addEventListener('abort', onAbort, { once: true })
    waitQueue.push(waiter)
  })
}

async function fileExists(path: string): Promise<boolean> {
  try {
    await access(path)
    return true
  } catch {
    return false
  }
}

function clampAspectRatio(width: number, height: number): number {
  if (!(width > 0 && height > 0)) return 0.72
  return Math.min(2.8, Math.max(0.35, Number((width / height).toFixed(4))))
}

async function inspectWithPdfinfo(src: string): Promise<PdfMeta | null> {
  try {
    const { stdout } = await execFileAsync('pdfinfo', [src], {
      timeout: 8000,
      maxBuffer: 512 * 1024,
    })
    const pagesMatch = /^Pages:\s+(\d+)/m.exec(stdout)
    const pageCount = pagesMatch ? Number(pagesMatch[1]) : 0
    if (!Number.isInteger(pageCount) || pageCount <= 0) return null
    const sizeMatch = /^Page size:\s+([\d.]+)\s*x\s*([\d.]+)/m.exec(stdout)
    const rotMatch = /^Page rot:\s+(-?\d+)/m.exec(stdout)
    let width = sizeMatch ? Number(sizeMatch[1]) : 0
    let height = sizeMatch ? Number(sizeMatch[2]) : 0
    const rot = rotMatch ? Number(rotMatch[1]) : 0
    if (Math.abs(rot) % 180 === 90) [width, height] = [height, width]
    return { pageCount, aspectRatio: clampAspectRatio(width, height) }
  } catch {
    return null
  }
}

async function inspectWithPdfLib(src: string): Promise<PdfMeta | null> {
  try {
    const pdf = await PDFDocument.load(await readFile(src), { ignoreEncryption: true })
    const pageCount = pdf.getPageCount()
    if (!Number.isInteger(pageCount) || pageCount <= 0) return null
    const first = pdf.getPage(0)
    let { width, height } = first.getSize()
    const rot = first.getRotation().angle
    if (Math.abs(rot) % 180 === 90) [width, height] = [height, width]
    return { pageCount, aspectRatio: clampAspectRatio(width, height) }
  } catch {
    return null
  }
}

/**
 * On-demand single-page PDF rasterizer & disk cache (`pages/<sha256>/p-<page>.jpg`).
 * Limits concurrent `pdftoppm` subprocesses and cancels queued requests if the client scrolls past.
 */
export class PdfPageCache {
  private metaCache = new Map<string, PdfMeta>()
  private metaInflight = new Map<string, Promise<PdfMeta | null>>()
  private inflight = new Map<string, Promise<string | null>>()

  async inspect(files: Files, doc: { hash: string; page_count?: number | null }): Promise<PdfMeta | null> {
    const cached = this.metaCache.get(doc.hash)
    if (cached) return cached

    const running = this.metaInflight.get(doc.hash)
    if (running) return running

    const task = (async () => {
      const src = files.original(doc.hash)
      if (!(await fileExists(src))) return null
      const meta = (await inspectWithPdfinfo(src)) ?? (await inspectWithPdfLib(src))
      if (!meta) return null
      if (this.metaCache.size >= MAX_META_CACHE) {
        const oldest = this.metaCache.keys().next().value
        if (oldest !== undefined) this.metaCache.delete(oldest)
      }
      this.metaCache.set(doc.hash, meta)
      return meta
    })().finally(() => {
      this.metaInflight.delete(doc.hash)
    })

    this.metaInflight.set(doc.hash, task)
    return task
  }

  async ensurePage(
    files: Files,
    doc: { hash: string },
    page: number,
    signal?: AbortSignal,
  ): Promise<string | null> {
    if (!Number.isInteger(page) || page < 1 || page > 20000) return null
    const dest = files.pageImage(doc.hash, page)
    if (await fileExists(dest)) return dest
    if (signal?.aborted) return null

    const key = `${doc.hash}:${page}`
    const existing = this.inflight.get(key)
    if (existing) {
      if (!signal) return existing
      return await new Promise<string | null>((resolve) => {
        const onAbort = () => resolve(null)
        signal.addEventListener('abort', onAbort, { once: true })
        void existing.then(
          (res) => {
            signal.removeEventListener('abort', onAbort)
            resolve(res)
          },
          () => {
            signal.removeEventListener('abort', onAbort)
            resolve(null)
          },
        )
      })
    }

    const release = await acquireSlot(signal)
    if (!release) return null

    if (await fileExists(dest)) {
      release()
      return dest
    }

    const existingAfterQueue = this.inflight.get(key)
    if (existingAfterQueue) {
      release()
      return await existingAfterQueue
    }

    const task = (async () => {
      const src = files.original(doc.hash)
      if (!(await fileExists(src))) return null
      await mkdir(files.pageDir(doc.hash), { recursive: true, mode: 0o700 })
      const tmpPrefix = join(files.root, 'tmp', 'page-' + randomBytes(10).toString('hex'))
      const tmpJpg = tmpPrefix + '.jpg'
      try {
        await execFileAsync(
          'pdftoppm',
          [
            '-f',
            String(page),
            '-l',
            String(page),
            '-jpeg',
            '-jpegopt',
            'quality=84,progressive=y,optimize=y',
            '-scale-to-x',
            '1600',
            '-scale-to-y',
            '-1',
            '-singlefile',
            src,
            tmpPrefix,
          ],
          { timeout: 20000, maxBuffer: 2 * 1024 * 1024 },
        )
        if (!(await fileExists(tmpJpg))) return null
        await rename(tmpJpg, dest)
        return dest
      } catch {
        await rm(tmpJpg, { force: true }).catch(() => {})
        return null
      }
    })().finally(() => {
      release()
      this.inflight.delete(key)
    })

    this.inflight.set(key, task)
    return await task
  }
}
