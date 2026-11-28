import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { access, rename, rm, writeFile } from 'node:fs/promises'
import { posix as posixPath, join } from 'node:path'
import { promisify } from 'node:util'
import yauzl from 'yauzl'
import type { Files } from './importer.ts'

const execFileAsync = promisify(execFile)
const MAX_COVER_CONCURRENCY = 3
const MAX_EPUB_COVER_BYTES = 16 * 1024 * 1024

let activeJobs = 0
const waitQueue: (() => void)[] = []

async function withCoverSlot<T>(fn: () => Promise<T>): Promise<T> {
  if (activeJobs >= MAX_COVER_CONCURRENCY) {
    await new Promise<void>((resolve) => waitQueue.push(resolve))
  }
  activeJobs++
  try {
    return await fn()
  } finally {
    activeJobs--
    waitQueue.shift()?.()
  }
}

async function fileExists(path: string): Promise<boolean> {
  try {
    await access(path)
    return true
  } catch {
    return false
  }
}

function isSupportedImageBytes(buf: Buffer): boolean {
  if (buf.length < 12) return false
  // JPEG
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return true
  // PNG
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return true
  // GIF
  if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x38) return true
  // WebP
  if (buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP')
    return true
  return false
}

async function extractPdfCover(pdfPath: string, files: Files, destPath: string): Promise<boolean> {
  const tmpPrefix = join(files.root, 'tmp', 'cover-' + randomBytes(10).toString('hex'))
  const tmpJpg = tmpPrefix + '.jpg'
  try {
    await execFileAsync(
      'pdftoppm',
      ['-f', '1', '-l', '1', '-jpeg', '-scale-to-x', '220', '-scale-to-y', '-1', '-singlefile', pdfPath, tmpPrefix],
      { timeout: 15000, maxBuffer: 2 * 1024 * 1024 },
    )
    if (!(await fileExists(tmpJpg))) return false
    await rename(tmpJpg, destPath)
    return true
  } catch {
    await rm(tmpJpg, { force: true }).catch(() => {})
    return false
  }
}

function readZipEntries(epubPath: string): Promise<Map<string, yauzl.Entry> & { zip?: yauzl.ZipFile }> {
  return new Promise((resolve, reject) => {
    yauzl.open(epubPath, { lazyEntries: true, autoClose: false }, (err, zip) => {
      if (err || !zip) return reject(err ?? new Error('Cannot open EPUB'))
      const entries = new Map<string, yauzl.Entry>() as Map<string, yauzl.Entry> & { zip?: yauzl.ZipFile }
      entries.zip = zip
      zip.on('entry', (entry) => {
        entries.set(entry.fileName.replace(/^\/+/, ''), entry)
        zip.readEntry()
      })
      zip.on('end', () => resolve(entries))
      zip.on('error', (e) => {
        try {
          zip.close()
        } catch {}
        reject(e)
      })
      zip.readEntry()
    })
  })
}

function readEntryBuffer(zip: yauzl.ZipFile, entry: yauzl.Entry, maxBytes: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    if (entry.uncompressedSize > maxBytes) return reject(new Error('Entry too large'))
    zip.openReadStream(entry, (err, stream) => {
      if (err || !stream) return reject(err ?? new Error('Cannot read entry'))
      const chunks: Buffer[] = []
      let total = 0
      stream.on('data', (chunk: Buffer) => {
        total += chunk.length
        if (total > maxBytes) {
          stream.destroy(new Error('Entry too large'))
          return
        }
        chunks.push(chunk)
      })
      stream.on('end', () => resolve(Buffer.concat(chunks)))
      stream.on('error', reject)
    })
  })
}

function parseAttr(tag: string, name: string): string | undefined {
  const re = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i')
  const m = tag.match(re)
  return m?.[1] ?? m?.[2]
}

function findOpfCoverHref(opfXml: string): string | null {
  const items: { id?: string; href?: string; mediaType?: string; properties?: string }[] = []
  for (const m of opfXml.matchAll(/<item\b[^>]*>/gi)) {
    const tag = m[0]
    items.push({
      id: parseAttr(tag, 'id'),
      href: parseAttr(tag, 'href'),
      mediaType: parseAttr(tag, 'media-type'),
      properties: parseAttr(tag, 'properties'),
    })
  }
  const imageItems = items.filter(
    (it) => it.href && it.mediaType && /^image\/(jpeg|jpg|png|webp|gif)$/i.test(it.mediaType),
  )
  if (!imageItems.length) return null

  // 1. EPUB 3 standard: properties="cover-image"
  const epub3 = imageItems.find((it) => /\bcover-image\b/i.test(it.properties ?? ''))
  if (epub3?.href) return epub3.href

  // 2. EPUB 2 standard: <meta name="cover" content="cover-id" />
  let coverId: string | undefined
  for (const m of opfXml.matchAll(/<meta\b[^>]*>/gi)) {
    const tag = m[0]
    if (parseAttr(tag, 'name')?.toLowerCase() === 'cover') {
      coverId = parseAttr(tag, 'content')
      if (coverId) break
    }
  }
  if (coverId) {
    const byId = imageItems.find((it) => it.id === coverId)
    if (byId?.href) return byId.href
  }

  // 3. Heuristic: id or href contains "cover"
  const byName = imageItems.find(
    (it) => /cover/i.test(it.id ?? '') || /(^|\/)cover[^/]*$/i.test(it.href ?? ''),
  )
  if (byName?.href) return byName.href

  return null
}

async function extractEpubCover(epubPath: string, files: Files, destPath: string): Promise<boolean> {
  let zip: yauzl.ZipFile | undefined
  try {
    const entries = await readZipEntries(epubPath)
    zip = entries.zip
    if (!zip) return false

    const containerEntry = entries.get('META-INF/container.xml')
    if (!containerEntry) return false
    const containerXml = (await readEntryBuffer(zip, containerEntry, 256 * 1024)).toString('utf8')
    const rootfileMatch = containerXml.match(/full-path\s*=\s*(?:"([^"]+)"|'([^']+)')/i)
    const opfPath = (rootfileMatch?.[1] ?? rootfileMatch?.[2] ?? '').replace(/^\/+/, '')
    if (!opfPath) return false

    const opfEntry = entries.get(opfPath)
    if (!opfEntry) return false
    const opfXml = (await readEntryBuffer(zip, opfEntry, 2 * 1024 * 1024)).toString('utf8')
    const rawHref = findOpfCoverHref(opfXml)
    if (!rawHref) return false

    const decodedHref = decodeURIComponent(rawHref.split('#')[0].split('?')[0])
    const opfDir = posixPath.dirname(opfPath)
    const resolved = posixPath.normalize(opfDir === '.' ? decodedHref : posixPath.join(opfDir, decodedHref)).replace(/^\/+/, '')
    const coverEntry = entries.get(resolved) ?? entries.get(decodedHref.replace(/^\/+/, ''))
    if (!coverEntry) return false

    const bytes = await readEntryBuffer(zip, coverEntry, MAX_EPUB_COVER_BYTES)
    if (!isSupportedImageBytes(bytes)) return false

    const tmpPath = join(files.root, 'tmp', 'cover-' + randomBytes(10).toString('hex'))
    await writeFile(tmpPath, bytes, { mode: 0o600 })
    await rename(tmpPath, destPath)
    return true
  } catch {
    return false
  } finally {
    try {
      zip?.close()
    } catch {}
  }
}

export class CoverCache {
  private inflight = new Map<string, Promise<string | null>>()
  private missing = new Set<string>()

  async ensure(files: Files, doc: { hash: string; format: 'pdf' | 'epub' }): Promise<string | null> {
    const dest = files.cover(doc.hash)
    if (await fileExists(dest)) return dest
    if (this.missing.has(doc.hash)) return null

    const running = this.inflight.get(doc.hash)
    if (running) return running

    const task = withCoverSlot(async () => {
      if (await fileExists(dest)) return dest
      const src = files.original(doc.hash)
      if (!(await fileExists(src))) return null
      const ok =
        doc.format === 'pdf'
          ? await extractPdfCover(src, files, dest)
          : await extractEpubCover(src, files, dest)
      if (!ok) {
        this.missing.add(doc.hash)
        return null
      }
      return dest
    }).finally(() => {
      this.inflight.delete(doc.hash)
    })

    this.inflight.set(doc.hash, task)
    return task
  }
}
