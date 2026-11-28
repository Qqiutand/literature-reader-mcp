import { createHash, randomBytes } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { mkdir, open, readFile, rename, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { ZipFile } from 'yazl'
import type { Store } from './store.ts'
import { AppError } from './types.ts'

/** One exported image, addressed by its stored blob key and its relative export path. */
export interface DocumentAsset {
  assetRef: string
  path: string
  mediaType: string
  size: number
}

const ASSET_REF = /^sha256\/([a-f0-9]{64})$/

/** Magic-byte sniffing keeps stored blobs usable without a second extension copy. */
export async function sniffMediaType(file: string): Promise<{ ext: string; mediaType: string } | null> {
  const handle = await open(file, 'r')
  try {
    const head = Buffer.alloc(512)
    const { bytesRead } = await handle.read(head, 0, head.length, 0)
    const bytes = head.subarray(0, bytesRead)
    const text = bytes.toString('utf8')
    if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff)
      return { ext: 'jpg', mediaType: 'image/jpeg' }
    if (bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])))
      return { ext: 'png', mediaType: 'image/png' }
    if (text.startsWith('GIF87a') || text.startsWith('GIF89a')) return { ext: 'gif', mediaType: 'image/gif' }
    if (bytes.length >= 12 && text.startsWith('RIFF') && text.slice(8, 12) === 'WEBP')
      return { ext: 'webp', mediaType: 'image/webp' }
    if (bytes.length >= 2 && bytes[0] === 0x42 && bytes[1] === 0x4d) return { ext: 'bmp', mediaType: 'image/bmp' }
    if (
      bytes.length >= 4 &&
      ((bytes[0] === 0x49 && bytes[1] === 0x49 && bytes[2] === 0x2a) ||
        (bytes[0] === 0x4d && bytes[1] === 0x4d && bytes[3] === 0x2a))
    )
      return { ext: 'tiff', mediaType: 'image/tiff' }
    if (text.includes('<svg')) return { ext: 'svg', mediaType: 'image/svg+xml' }
    return null
  } finally {
    await handle.close()
  }
}

async function describeAsset(root: string, assetRef: string): Promise<DocumentAsset | null> {
  const match = ASSET_REF.exec(assetRef)
  if (!match) return null
  const file = join(root, 'assets', match[1])
  let size: number
  try {
    size = (await stat(file)).size
  } catch {
    return null
  }
  const type = await sniffMediaType(file)
  if (!type) return null
  return { assetRef, path: `images/${match[1]}.${type.ext}`, mediaType: type.mediaType, size }
}

const assetCache = new Map<string, { version: number; assets: DocumentAsset[] }>()

/** Export folder name for a document title; no path separators or control characters. */
export function safeExportName(title: string) {
  return title.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').trim().slice(0, 120) || 'document'
}

/** Images referenced by the document, ready for a `images/<hash>.<ext>` export folder. */
export async function documentAssets(store: Store, docId: string): Promise<DocumentAsset[]> {
  const version = store.document(docId).version,
    cached = assetCache.get(docId)
  if (cached?.version === version) return cached.assets
  const assets: DocumentAsset[] = []
  for (const ref of store.assetPaths(docId)) {
    const asset = await describeAsset(store.root, ref)
    if (asset) assets.push(asset)
  }
  assetCache.set(docId, { version, assets })
  return assets
}

/**
 * Markdown with image links rewritten from `sha256/<hash>` to `images/<hash>.<ext>`,
 * so an export stays self-contained once the returned assets are written next to it.
 */
export async function exportDocument(store: Store, docId: string) {
  const content = store.markdown(docId, 0, Number.MAX_SAFE_INTEGER),
    assets = await documentAssets(store, docId),
    paths = new Map(assets.map((asset) => [asset.assetRef, asset.path])),
    markdown = content.markdown.replace(/\((sha256\/[a-f0-9]{64})\)/g, (match, ref: string) => {
      const path = paths.get(ref)
      return path ? `(${path})` : match
    })
  return { ...content, markdown, assets }
}

/** One exported page of Markdown; the asset manifest is only repeated on the first page. */
export async function exportChunk(store: Store, docId: string, charOffset: number, maxChars: number) {
  const exported = await exportDocument(store, docId)
  if (charOffset > exported.markdown.length)
    throw new AppError('INVALID_CURSOR', 'charOffset 超出导出正文长度')
  const markdown = exported.markdown.slice(charOffset, charOffset + maxChars)
  const next = charOffset + markdown.length
  return {
    documentRef: exported.documentRef,
    title: exported.title,
    format: exported.format,
    charOffset,
    nextOffset: next < exported.markdown.length ? next : null,
    totalChars: exported.markdown.length,
    markdown,
    assets: charOffset === 0 ? exported.assets : [],
  }
}

/** Read one referenced image for `reader_export_asset`, rejecting foreign and oversized blobs. */
export async function readDocumentAsset(store: Store, docId: string, assetRef: string, maxBytes: number) {
  const asset = (await documentAssets(store, docId)).find((entry) => entry.assetRef === assetRef)
  if (!asset) throw new AppError('NOT_FOUND', '图片不存在或不属于此文献', 404)
  if (asset.size > maxBytes)
    throw new AppError(
      'ASSET_TOO_LARGE',
      `图片 ${Math.round(asset.size / 1024)}KB 超过单张 ${Math.round(maxBytes / 1024)}KB 上限；请改用浏览器「导出含图片」ZIP`,
      413,
    )
  const bytes = await readFile(join(store.root, 'assets', ASSET_REF.exec(assetRef)![1]))
  return { ...asset, base64: bytes.toString('base64') }
}

/**
 * Absolute local path of one referenced image, so a caller can hand it to an image viewer
 * (`view_image`, `read`) instead of paying for base64 in the transcript. Ownership is still
 * enforced against this document's own asset list.
 */
export async function localDocumentAsset(store: Store, docId: string, assetRef: string) {
  const asset = (await documentAssets(store, docId)).find((entry) => entry.assetRef === assetRef)
  if (!asset) throw new AppError('NOT_FOUND', '图片不存在或不属于此文献', 404)
  return { ...asset, file: join(store.root, 'assets', ASSET_REF.exec(assetRef)![1]) }
}

/** Whole-document ZIP (Markdown + `images/`) written inside the data directory's `exports` folder. */
export interface DocumentArchive {
  documentRef: string
  title: string
  format: string
  version: number
  path: string
  markdownFile: string
  assetCount: number
  bytes: number
  sha256: string
  replaced: boolean
}

/**
 * Streaming bundle for `reader_export_archive`: the ZIP never leaves the host, so callers only
 * receive its path. The file name carries the document version, so a re-parse yields a new file
 * instead of silently overwriting an older export.
 */
export async function exportDocumentArchive(store: Store, docId: string): Promise<DocumentArchive> {
  const exported = await exportDocument(store, docId),
    version = store.document(docId).version,
    name = safeExportName(exported.title),
    markdownFile = `${name}.md`,
    directory = join(store.root, 'exports'),
    file = join(directory, `${name}-v${version}.zip`),
    temporary = `${file}.${randomBytes(4).toString('hex')}.part`
  await mkdir(directory, { recursive: true, mode: 0o700 })
  const zip = new ZipFile()
  zip.addBuffer(Buffer.from(exported.markdown, 'utf8'), markdownFile)
  for (const asset of exported.assets)
    zip.addFile(join(store.root, 'assets', asset.assetRef.slice('sha256/'.length)), asset.path)
  // A crypto Hash must not sit inside pipeline(): it truncates the file it writes through.
  const hash = createHash('sha256')
  zip.outputStream.on('data', (chunk) => hash.update(chunk))
  const written = pipeline(zip.outputStream, createWriteStream(temporary, { mode: 0o600 }))
  zip.end()
  try {
    await written
  } catch (error) {
    await rm(temporary, { force: true })
    throw error
  }
  const bytes = (await stat(temporary)).size,
    replaced = await stat(file).then(
      () => true,
      () => false,
    )
  await rename(temporary, file)
  return {
    documentRef: exported.documentRef,
    title: exported.title,
    format: exported.format,
    version,
    path: file,
    markdownFile,
    assetCount: exported.assets.length,
    bytes,
    sha256: hash.digest('hex'),
    replaced,
  }
}
