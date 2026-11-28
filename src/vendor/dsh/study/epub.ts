/**
 * EPUB 2/3 local import pipeline. EPUB is a ZIP container, so it reuses the
 * same bounded archive reader as MinerU results, resolves the OPF manifest and
 * spine, projects semantic XHTML blocks onto the shared StudyBlock model, and
 * persists referenced images as content-addressed assets.
 *
 * The reader intentionally ignores publisher JavaScript and remote resources.
 * DRM/encrypted EPUBs are rejected because their spine content cannot be
 * inspected or cited safely.
 * @module @deepseek-ai/dsh-study/epub
 */

import { createHash } from 'node:crypto'
import { basename, extname, posix } from 'node:path'
import { parse, parseFragment, type DefaultTreeAdapterTypes } from 'parse5'
import { StudyError } from '../protocol/error.ts'
import type { BlobKey } from './blob-store.ts'
import type { OutlineItem, StudyBlock } from './types.ts'
import {
  canonicalizeBlockDrafts,
  renderBlockMarkdown,
  type BlockDraft as RawStudyBlock,
  type NormalizedDocument,
} from '../extraction/canonicalizer.ts'
import {
  readArchive,
  validateEntryName,
  type ArchiveEntry,
  type ArchiveLimits,
} from '../extraction/archive-reader.ts'

export interface EpubTocEntry {
  readonly title: string
  readonly depth: number
  readonly path: string
  readonly fragment?: string
  readonly readerHref: string
}

interface ManifestItem {
  readonly id: string
  /** OPF-relative href retained for epub.js Section/rendition navigation. */
  readonly readerHref: string
  /** ZIP entry path used only for bounded archive reads and asset resolution. */
  readonly path: string
  readonly mediaType: string
  readonly properties: readonly string[]
}

interface SpineItem {
  readonly idref: string
  readonly linear: boolean
}

/** Result of one EPUB import before it is committed as a revision. */
export interface NormalizedEpub extends NormalizedDocument {
  readonly title?: string
  readonly authors: readonly string[]
  readonly spineCount: number
}

/** Native EPUB spine metadata used to preview both new and legacy imports. */
export interface EpubSpinePreview {
  readonly spineIndex: number
  readonly href: string
  readonly title: string
}

/** Read only package/spine metadata without normalizing or persisting content. */
export async function inspectEpubSpine(
  epubPath: string,
  limits: ArchiveLimits,
): Promise<readonly EpubSpinePreview[]> {
  const entries = await readArchive(epubPath, limits)
  const byName = new Map(entries.map((entry) => [entry.name, entry] as const))
  assertEpubContainer(byName)
  const container = requiredText(byName, 'META-INF/container.xml')
  const packagePath = attributeOfFirst(container, 'rootfile', 'full-path')
  if (packagePath === undefined)
    throw new StudyError('EPUB container.xml has no rootfile full-path', 'EPUB_CONTAINER_INVALID')
  const opfPath = resolveContainerPath('', packagePath)
  const opf = requiredText(byName, opfPath)
  const manifest = parseManifest(opf, posix.dirname(opfPath))
  const declaredSpine = parseSpine(opf)
  assertSpineManifestReferences(manifest, declaredSpine)
  const spine = selectReadableSpine(manifest, declaredSpine)
  assertReadableSpine(byName, manifest, spine)
  const labels = parseNavigationLabels(byName, manifest, opf)
  return spine.flatMap((entry, spineIndex) => {
    const item = manifest.get(entry.idref)
    if (item === undefined || !isXhtml(item.mediaType, item.path)) return []
    return [
      {
        spineIndex,
        href: item.readerHref,
        title: labels.get(item.path) ?? humanizeFileName(item.path),
      },
    ]
  })
}

const IMAGE_MEDIA = new Set([
  'image/jpeg',
  'image/png',
  'image/gif',
  'image/svg+xml',
  'image/webp',
  'image/bmp',
  'image/tiff',
])

/**
 * Normalize one EPUB archive into the shared block/citation model.
 * @param epubPath - absolute path of the uploaded EPUB file.
 * @param limits - bounded ZIP policy.
 * @param putAsset - persists one image and returns its blob key.
 * @returns canonical blocks, outline, Markdown, metadata, and assets.
 */
export async function normalizeEpub(
  epubPath: string,
  limits: ArchiveLimits,
  putAsset: (data: Uint8Array, name: string) => Promise<BlobKey>,
): Promise<NormalizedEpub> {
  const entries = await readArchive(epubPath, limits)
  return await normalizeEpubEntries(entries, putAsset)
}

/**
 * Normalize already bounded EPUB entries. Keeping the container reader and
 * semantic parser separate makes the parser deterministic and independently
 * testable while all untrusted ZIP limits remain enforced by `readArchive`.
 * @param entries - entries already validated and bounded by `readArchive`.
 * @param putAsset - persists one referenced image and returns its blob key.
 * @returns canonical blocks, outline, Markdown, metadata, and assets.
 */
export async function normalizeEpubEntries(
  entries: readonly ArchiveEntry[],
  putAsset: (data: Uint8Array, name: string) => Promise<BlobKey>,
): Promise<NormalizedEpub> {
  const byName = new Map(entries.map((entry) => [entry.name, entry] as const))
  assertEpubContainer(byName)

  const container = requiredText(byName, 'META-INF/container.xml')
  const packagePath = attributeOfFirst(container, 'rootfile', 'full-path')
  if (packagePath === undefined) {
    throw new StudyError('EPUB container.xml has no rootfile full-path', 'EPUB_CONTAINER_INVALID')
  }
  const opfPath = resolveContainerPath('', packagePath)
  const opf = requiredText(byName, opfPath)
  const opfDir = posix.dirname(opfPath)
  const title = textOfFirst(opf, 'dc:title') ?? textOfFirst(opf, 'title')
  const authors = textsOf(opf, 'creator')
  const manifest = parseManifest(opf, opfDir)
  const declaredSpine = parseSpine(opf)
  if (declaredSpine.length === 0) {
    throw new StudyError('EPUB package has an empty spine', 'EPUB_SPINE_EMPTY')
  }
  assertSpineManifestReferences(manifest, declaredSpine)
  const spine = selectReadableSpine(manifest, declaredSpine)
  if (spine.length === 0) {
    throw new StudyError('EPUB spine contains no readable XHTML documents', 'EPUB_SPINE_EMPTY')
  }
  assertReadableSpine(byName, manifest, spine)

  const nav = parseNavigation(byName, manifest, opf, opfDir)
  const rawEntries: { readonly block: RawStudyBlock; readonly path: string; readonly anchorIds: readonly string[] }[] =
    []
  const referencedAssets = new Set<string>()
  const hasToc = nav.toc.length > 0

  for (let index = 0; index < spine.length; index += 1) {
    const idref = spine[index]!.idref
    const item = manifest.get(idref)
    if (item === undefined) {
      throw new StudyError(`EPUB spine references missing manifest item "${idref}"`, 'EPUB_MANIFEST_INVALID')
    }
    if (!isXhtml(item.mediaType, item.path)) continue
    const entry = byName.get(item.path)
    if (entry === undefined) {
      throw new StudyError(`EPUB spine resource is missing: ${item.path}`, 'EPUB_RESOURCE_MISSING')
    }
    const logicalPage = index + 1
    const chapterLabel = nav.labels.get(item.path) ?? humanizeFileName(item.path)
    const chapter = parseXhtmlBlocksDetailed(
      decodeMarkup(entry.data),
      item.path,
      logicalPage,
      chapterLabel,
      item.readerHref,
      nav.pageList,
      hasToc,
    )
    for (const itemBlock of chapter) {
      if (itemBlock.block.assetPath !== undefined) referencedAssets.add(itemBlock.block.assetPath)
      rawEntries.push({ block: itemBlock.block, path: item.path, anchorIds: itemBlock.anchorIds })
    }
  }

  if (rawEntries.length === 0) {
    throw new StudyError('EPUB spine contains no readable XHTML blocks', 'EPUB_NO_CONTENT')
  }

  const assets = new Map<string, BlobKey>()
  for (const path of referencedAssets) {
    const entry = byName.get(path)
    if (entry === undefined) continue
    const manifestItem = [...manifest.values()].find((item) => item.path === path)
    if (manifestItem !== undefined && !IMAGE_MEDIA.has(manifestItem.mediaType) && !looksLikeImage(path))
      continue
    assets.set(path, await putAsset(entry.data, basename(path)))
  }
  const remappedEntries = rawEntries.map((entry) => {
    const block = entry.block
    if (block.assetPath === undefined) return entry
    const blob = assets.get(block.assetPath)
    if (blob !== undefined) return { ...entry, block: { ...block, assetPath: blob } }
    // Keep the semantic image block but omit an unresolved path rather than
    // leaking an arbitrary container path into the browser.
    const { assetPath: _omitted, ...withoutAsset } = block
    return { ...entry, block: withoutAsset }
  })
  const survivingEntries = remappedEntries.filter(
    ({ block }) => block.type === 'image' || block.text.replace(/\s+/g, ' ').trim() !== '',
  )
  const normalized = canonicalizeBlockDrafts(
    survivingEntries.map((entry) => entry.block),
    assets,
  )
  const enriched = applyEpubNavigation(normalized, survivingEntries, nav.toc)
  return {
    ...enriched,
    ...(title !== undefined && title.trim() !== '' ? { title: decodeEntities(stripMarkup(title)) } : {}),
    authors,
    spineCount: spine.length,
  }
}

function assertEpubContainer(entries: ReadonlyMap<string, ArchiveEntry>): void {
  const mimetype = entries.get('mimetype')
  if (mimetype !== undefined) {
    const value = Buffer.from(mimetype.data).toString('utf8').trim()
    if (value !== 'application/epub+zip') {
      throw new StudyError(`invalid EPUB mimetype: ${value}`, 'EPUB_MIMETYPE_INVALID')
    }
  }
  if (!entries.has('META-INF/container.xml')) {
    throw new StudyError('EPUB is missing META-INF/container.xml', 'EPUB_CONTAINER_INVALID')
  }
}

function assertReadableSpine(
  entries: ReadonlyMap<string, ArchiveEntry>,
  manifest: ReadonlyMap<string, ManifestItem>,
  spine: readonly SpineItem[],
): void {
  const encryption = entries.get('META-INF/encryption.xml')
  if (encryption === undefined) return
  const encryptedPaths = new Set<string>()
  const markup = decodeMarkup(encryption.data)
  for (const tag of matchingStartTags(markup, 'CipherReference')) {
    const uri = readAttribute(tag, 'URI')
    if (uri === undefined) continue
    try {
      encryptedPaths.add(resolveContainerPath('', uri))
    } catch {
      throw new StudyError('EPUB encryption.xml contains an unsafe resource path', 'EPUB_ENCRYPTED')
    }
  }
  const spinePaths = new Set(
    spine
      .map((item) => manifest.get(item.idref)?.path)
      .filter((value): value is string => value !== undefined),
  )
  for (const path of encryptedPaths) {
    if (spinePaths.has(path)) {
      throw new StudyError('encrypted/DRM EPUB spine content is not supported', 'EPUB_ENCRYPTED')
    }
  }
}

function decodeMarkup(data: Uint8Array): string {
  const bytes = Buffer.from(data)
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return bytes.subarray(2).toString('utf16le')
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    const swapped = Buffer.allocUnsafe(bytes.length - 2)
    for (let index = 2; index + 1 < bytes.length; index += 2) {
      swapped[index - 2] = bytes[index + 1]!
      swapped[index - 1] = bytes[index]!
    }
    return swapped.toString('utf16le')
  }
  return bytes.toString('utf8').replace(/^\uFEFF/, '')
}

function requiredText(entries: ReadonlyMap<string, ArchiveEntry>, path: string): string {
  const entry = entries.get(path)
  if (entry === undefined) throw new StudyError(`EPUB resource is missing: ${path}`, 'EPUB_RESOURCE_MISSING')
  return decodeMarkup(entry.data)
}

function parseManifest(opf: string, opfDir: string): Map<string, ManifestItem> {
  const items = new Map<string, ManifestItem>()
  for (const tag of matchingStartTags(opf, 'item')) {
    const id = readAttribute(tag, 'id')
    const href = readAttribute(tag, 'href')
    const mediaType = readAttribute(tag, 'media-type') ?? 'application/octet-stream'
    if (id === undefined || href === undefined) continue
    const readerHref = normalizeReaderHref(opfDir, href)
    const path = resolveContainerPath(opfDir, readerHref)
    const properties = (readAttribute(tag, 'properties') ?? '').split(/\s+/).filter(Boolean)
    items.set(id, { id, readerHref, path, mediaType, properties })
  }
  if (items.size === 0) throw new StudyError('EPUB OPF manifest is empty', 'EPUB_MANIFEST_INVALID')
  return items
}

function parseSpine(opf: string): SpineItem[] {
  const spineMatch = /<(?:[\w.-]+:)?spine\b[^>]*>([\s\S]*?)<\/(?:[\w.-]+:)?spine\s*>/i.exec(opf)
  const body = spineMatch?.[1] ?? opf
  const items: SpineItem[] = []
  for (const tag of matchingStartTags(body, 'itemref')) {
    const idref = readAttribute(tag, 'idref')
    const linear = readAttribute(tag, 'linear')
    if (idref !== undefined) items.push({ idref, linear: linear !== 'no' })
  }
  return items
}

/** Reject broken manifest references before applying reader-oriented spine fallback rules. */
function assertSpineManifestReferences(
  manifest: ReadonlyMap<string, ManifestItem>,
  spine: readonly SpineItem[],
): void {
  for (const item of spine) {
    if (!manifest.has(item.idref)) {
      throw new StudyError(
        `EPUB spine references missing manifest item "${item.idref}"`,
        'EPUB_MANIFEST_INVALID',
      )
    }
  }
}

/**
 * Prefer normal linear reading order, but accept publishers that incorrectly
 * mark every chapter `linear="no"`. Navigation documents never become prose.
 */
function selectReadableSpine(
  manifest: ReadonlyMap<string, ManifestItem>,
  spine: readonly SpineItem[],
): readonly SpineItem[] {
  const readable = spine.filter(({ idref }) => {
    const item = manifest.get(idref)
    return item !== undefined && isXhtml(item.mediaType, item.path) && !item.properties.includes('nav')
  })
  const linear = readable.filter((item) => item.linear)
  return linear.length > 0 ? linear : readable
}

interface ParsedNavigation {
  readonly toc: readonly EpubTocEntry[]
  readonly labels: ReadonlyMap<string, string>
  readonly pageList: ReadonlyMap<string, string>
}

function parseNavigation(
  entries: ReadonlyMap<string, ArchiveEntry>,
  manifest: ReadonlyMap<string, ManifestItem>,
  opf: string,
  opfDir: string,
): ParsedNavigation {
  const toc: EpubTocEntry[] = []
  const labels = new Map<string, string>()
  const pageList = new Map<string, string>()

  const navItem = [...manifest.values()].find((item) => item.properties.includes('nav'))
  if (navItem !== undefined) {
    const entry = entries.get(navItem.path)
    if (entry !== undefined) {
      parseNavDocument(decodeMarkup(entry.data), navItem.path, opfDir, toc, pageList)
    }
  }

  const spineTag = /<(?:[\w.-]+:)?spine\b[^>]*>/i.exec(opf)?.[0]
  const tocId = spineTag === undefined ? undefined : readAttribute(spineTag, 'toc')
  const ncxItem =
    (tocId === undefined ? undefined : manifest.get(tocId)) ??
    [...manifest.values()].find((item) => item.mediaType === 'application/x-dtbncx+xml')
  if (ncxItem !== undefined) {
    const entry = entries.get(ncxItem.path)
    if (entry !== undefined) {
      const ncxMarkup = decodeMarkup(entry.data)
      if (toc.length === 0) parseNcxToc(ncxMarkup, ncxItem.path, opfDir, toc)
      if (pageList.size === 0) parseNcxPageList(ncxMarkup, ncxItem.path, pageList)
    }
  }

  for (const item of toc) {
    if (!labels.has(item.path)) labels.set(item.path, item.title)
  }
  return { toc, labels, pageList }
}

function parseNavigationLabels(
  entries: ReadonlyMap<string, ArchiveEntry>,
  manifest: ReadonlyMap<string, ManifestItem>,
  opf: string,
  opfDir = '',
): Map<string, string> {
  return new Map(parseNavigation(entries, manifest, opf, opfDir).labels)
}

function splitHref(rawHref: string): { target: string; fragment?: string } | null {
  const trimmed = rawHref.trim()
  if (trimmed === '' || /^(?:https?:|mailto:|javascript:|data:)/i.test(trimmed)) return null
  const hashIdx = trimmed.indexOf('#')
  const beforeHash = hashIdx >= 0 ? trimmed.slice(0, hashIdx) : trimmed
  const rawFragment = hashIdx >= 0 ? trimmed.slice(hashIdx + 1) : ''
  const target = beforeHash.split('?', 1)[0] ?? ''
  if (target === '' && rawFragment === '') return null
  let fragment: string | undefined
  if (rawFragment !== '') {
    try {
      fragment = decodeURIComponent(rawFragment)
    } catch {
      fragment = rawFragment
    }
  }
  return { target, ...(fragment !== undefined ? { fragment } : {}) }
}

function toReaderHref(opfDir: string, containerPath: string, fragment?: string): string {
  const base = opfDir === '' || opfDir === '.' ? '' : opfDir
  const rel = base === '' ? containerPath : posix.relative(base, containerPath)
  return fragment !== undefined && fragment !== '' ? `${rel}#${fragment}` : rel
}

function parseNavDocument(
  markup: string,
  documentPath: string,
  opfDir: string,
  toc: EpubTocEntry[],
  pageList: Map<string, string>,
): void {
  const doc = parse(markup)
  const navs = descendantElements(doc).filter((el) => el.tagName.toLowerCase() === 'nav')
  const tocNav =
    navs.find((el) => /(?:^|\s)toc(?:\s|$)/i.test(attribute(el, 'epub:type') ?? attribute(el, 'type') ?? '')) ??
    navs.find((el) => (attribute(el, 'role') ?? '').toLowerCase() === 'doc-toc') ??
    navs[0]

  if (tocNav !== undefined) {
    const walkList = (list: EpubElement, depth: number): void => {
      for (const li of directChildElements(list, 'li')) {
        const anchor = findDirectNavAnchor(li)
        if (anchor !== undefined) {
          const rawHref = attribute(anchor, 'href')
          const parsed = rawHref !== undefined ? splitHref(rawHref) : null
          const title = semanticNodeText(anchor)
          if (parsed !== null && title !== '') {
            try {
              const path =
                parsed.target === ''
                  ? documentPath
                  : resolveContainerPath(posix.dirname(documentPath), parsed.target)
              toc.push({
                title,
                depth,
                path,
                ...(parsed.fragment !== undefined ? { fragment: parsed.fragment } : {}),
                readerHref: toReaderHref(opfDir, path, parsed.fragment),
              })
            } catch {
              // Ignore unsafe/malformed TOC links instead of aborting import.
            }
          }
        }
        const nestedLists = li.childNodes.filter(
          (n): n is EpubElement =>
            isElement(n) && (n.tagName.toLowerCase() === 'ol' || n.tagName.toLowerCase() === 'ul'),
        )
        for (const nested of nestedLists) walkList(nested, depth + 1)
      }
    }
    const topLists = tocNav.childNodes.filter(
      (n): n is EpubElement =>
        isElement(n) && (n.tagName.toLowerCase() === 'ol' || n.tagName.toLowerCase() === 'ul'),
    )
    if (topLists.length > 0) {
      for (const list of topLists) walkList(list, 1)
    } else {
      const firstList = descendantElements(tocNav).find(
        (el) => el.tagName.toLowerCase() === 'ol' || el.tagName.toLowerCase() === 'ul',
      )
      if (firstList !== undefined) walkList(firstList, 1)
    }
  }

  const pageNav =
    navs.find((el) =>
      /(?:^|\s)page-list(?:\s|$)/i.test(attribute(el, 'epub:type') ?? attribute(el, 'type') ?? ''),
    ) ?? navs.find((el) => (attribute(el, 'role') ?? '').toLowerCase() === 'doc-pagelist')
  if (pageNav !== undefined) {
    for (const anchor of descendantElements(pageNav)) {
      if (anchor.tagName.toLowerCase() !== 'a') continue
      const rawHref = attribute(anchor, 'href')
      const parsed = rawHref !== undefined ? splitHref(rawHref) : null
      const label = semanticNodeText(anchor)
      if (parsed === null || label === '') continue
      try {
        const path =
          parsed.target === ''
            ? documentPath
            : resolveContainerPath(posix.dirname(documentPath), parsed.target)
        const key = parsed.fragment !== undefined ? `${path}#${parsed.fragment}` : path
        if (!pageList.has(key)) pageList.set(key, label)
      } catch {
        // Ignore malformed page-list links.
      }
    }
  }
}

function findDirectNavAnchor(li: EpubElement): EpubElement | undefined {
  for (const child of li.childNodes) {
    if (!isElement(child)) continue
    const tag = child.tagName.toLowerCase()
    if (tag === 'ol' || tag === 'ul') continue
    if (tag === 'a') return child
    const nested = findDirectNavAnchor(child)
    if (nested !== undefined) return nested
  }
  return undefined
}

function parseNcxToc(
  markup: string,
  documentPath: string,
  opfDir: string,
  toc: EpubTocEntry[],
): void {
  const navMapMatch = /<(?:[\w.-]+:)?navMap\b[^>]*>([\s\S]*?)<\/(?:[\w.-]+:)?navMap\s*>/i.exec(markup)
  const body = navMapMatch?.[1] ?? markup
  const tokenRe =
    /<(\/?)(?:[\w.-]+:)?(navPoint|text|content)\b([^>]*?)(\/?)>|([^<]+)/gi
  interface PendingPoint {
    readonly depth: number
    title: string
    src?: string
    emitted: boolean
  }
  const stack: PendingPoint[] = []
  let inText = false
  let textBuf = ''

  const flushPoint = (point: PendingPoint): void => {
    if (point.emitted) return
    point.emitted = true
    const title = decodeEntities(stripMarkup(point.title)).trim()
    if (title === '' || point.src === undefined) return
    const parsed = splitHref(point.src)
    if (parsed === null) return
    try {
      const path = resolveContainerPath(posix.dirname(documentPath), parsed.target)
      toc.push({
        title,
        depth: point.depth,
        path,
        ...(parsed.fragment !== undefined ? { fragment: parsed.fragment } : {}),
        readerHref: toReaderHref(opfDir, path, parsed.fragment),
      })
    } catch {
      // Ignore unsafe NCX src paths.
    }
  }

  for (const match of body.matchAll(tokenRe)) {
    const [, closing, rawTag, attrs, selfClosing, rawText] = match
    if (rawText !== undefined) {
      if (inText) textBuf += rawText
      continue
    }
    const tag = (rawTag ?? '').toLowerCase()
    if (tag === 'navpoint') {
      if (closing === '/') {
        const finished = stack.pop()
        if (finished !== undefined) flushPoint(finished)
      } else {
        // Parent's own label/content appears before nested navPoints.
        const parent = stack.at(-1)
        if (parent !== undefined && parent.title !== '' && parent.src !== undefined) flushPoint(parent)
        const point: PendingPoint = { depth: stack.length + 1, title: '', emitted: false }
        if (selfClosing !== '/') stack.push(point)
      }
    } else if (tag === 'text') {
      if (closing === '/') {
        inText = false
        const current = stack.at(-1)
        if (current !== undefined && current.title === '') current.title = textBuf
        textBuf = ''
      } else if (selfClosing !== '/') {
        inText = true
        textBuf = ''
      }
    } else if (tag === 'content' && closing !== '/') {
      const current = stack.at(-1)
      if (current !== undefined && current.src === undefined) {
        current.src = readAttribute(attrs ?? '', 'src')
      }
    }
  }
  while (stack.length > 0) flushPoint(stack.pop()!)
}

function parseNcxPageList(markup: string, documentPath: string, pageList: Map<string, string>): void {
  const listMatch = /<(?:[\w.-]+:)?pageList\b[^>]*>([\s\S]*?)<\/(?:[\w.-]+:)?pageList\s*>/i.exec(markup)
  if (!listMatch) return
  const targetRe = /<(?:[\w.-]+:)?pageTarget\b[^>]*>([\s\S]*?)<\/(?:[\w.-]+:)?pageTarget\s*>/gi
  for (const match of (listMatch[1] ?? '').matchAll(targetRe)) {
    const body = match[1] ?? ''
    const srcTag = /<(?:[\w.-]+:)?content\b[^>]*>/i.exec(body)?.[0]
    const src = srcTag === undefined ? undefined : readAttribute(srcTag, 'src')
    const label = textOfFirst(body, 'text')
    if (src === undefined || label === undefined) continue
    const parsed = splitHref(src)
    const cleanLabel = decodeEntities(stripMarkup(label)).trim()
    if (parsed === null || cleanLabel === '') continue
    try {
      const path = resolveContainerPath(posix.dirname(documentPath), parsed.target)
      const key = parsed.fragment !== undefined ? `${path}#${parsed.fragment}` : path
      if (!pageList.has(key)) pageList.set(key, cleanLabel)
    } catch {
      // Ignore malformed pageTarget entries.
    }
  }
}

function applyEpubNavigation(
  normalized: NormalizedDocument,
  survivingEntries: readonly { readonly path: string; readonly anchorIds: readonly string[] }[],
  toc: readonly EpubTocEntry[],
): NormalizedDocument {
  const anchorToOrdinal = new Map<string, number>()
  const pathToFirstOrdinal = new Map<string, number>()

  for (let ordinal = 0; ordinal < normalized.blocks.length; ordinal += 1) {
    const meta = survivingEntries[ordinal]
    if (meta === undefined) continue
    if (!pathToFirstOrdinal.has(meta.path)) pathToFirstOrdinal.set(meta.path, ordinal)
    for (const id of meta.anchorIds) {
      const key = `${meta.path}#${id}`
      if (!anchorToOrdinal.has(key)) anchorToOrdinal.set(key, ordinal)
    }
  }

  if (toc.length === 0) {
    const outline = normalized.outline.map((item) => {
      const block = normalized.blocks[item.startOrdinal]
      const href = block?.sourceLocator?.href
      const printPage = block?.sourceLocator?.printPage
      return {
        ...item,
        ...(href !== undefined ? { href } : {}),
        ...(printPage !== undefined ? { printPage } : {}),
      }
    })
    return { ...normalized, outline }
  }

  const resolved: Array<{
    readonly title: string
    readonly depth: number
    readonly startOrdinal: number
    readonly page: number
    readonly href: string
    readonly printPage?: string
  }> = []
  const seen = new Set<string>()
  for (const entry of toc) {
    const ordinal =
      (entry.fragment !== undefined ? anchorToOrdinal.get(`${entry.path}#${entry.fragment}`) : undefined) ??
      pathToFirstOrdinal.get(entry.path)
    if (ordinal === undefined) continue
    const dedupeKey = `${ordinal}\0${entry.depth}\0${entry.title}`
    if (seen.has(dedupeKey)) continue
    seen.add(dedupeKey)
    const targetBlock = normalized.blocks[ordinal]
    const printPage = targetBlock?.sourceLocator?.printPage
    resolved.push({
      title: entry.title,
      depth: Math.max(1, entry.depth),
      startOrdinal: ordinal,
      page: targetBlock?.page ?? 1,
      href: entry.readerHref,
      ...(printPage !== undefined ? { printPage } : {}),
    })
  }

  if (resolved.length === 0) {
    return normalized
  }

  const outline: OutlineItem[] = resolved.map((item, index) => {
    const nextStart = resolved[index + 1]?.startOrdinal
    const endOrdinal =
      nextStart !== undefined && nextStart >= item.startOrdinal ? nextStart : normalized.blocks.length
    return {
      id: createHash('sha256')
        .update(`${normalized.sha256}\0toc\0${index}\0${item.startOrdinal}\0${item.title}`)
        .digest('hex'),
      title: item.title,
      depth: item.depth,
      page: item.page,
      startOrdinal: item.startOrdinal,
      endOrdinal,
      href: item.href,
      ...(item.printPage !== undefined ? { printPage: item.printPage } : {}),
    }
  })

  // Rebuild block headingPaths using the authoritative TOC hierarchy, while
  // allowing finer in-chapter DOM titles to nest beneath the active TOC node.
  const tocAtOrdinal = new Map<number, typeof resolved>()
  for (const item of resolved) {
    const list = tocAtOrdinal.get(item.startOrdinal)
    if (list) list.push(item)
    else tocAtOrdinal.set(item.startOrdinal, [item])
  }

  const tocStack: { title: string; depth: number }[] = []
  let subHeading: { title: string; depth: number }[] = []
  const blocks: StudyBlock[] = normalized.blocks.map((block) => {
    const startingToc = tocAtOrdinal.get(block.ordinal)
    if (startingToc !== undefined) {
      for (const item of startingToc) {
        while (tocStack.length > 0 && tocStack.at(-1)!.depth >= item.depth) tocStack.pop()
        tocStack.push({ title: item.title, depth: item.depth })
      }
      subHeading = []
    }

    if (block.type === 'title') {
      const topToc = tocStack.at(-1)
      if (topToc !== undefined && normalizeTitleForCompare(topToc.title) === normalizeTitleForCompare(block.text)) {
        return { ...block, headingPath: tocStack.slice(0, -1).map((h) => h.title) }
      }
      const baseDepth = topToc?.depth ?? 0
      const domDepth = Math.max(1, block.headingPath.length + 1)
      const effectiveDepth = baseDepth + domDepth
      while (subHeading.length > 0 && subHeading.at(-1)!.depth >= effectiveDepth) subHeading.pop()
      const headingPath = [...tocStack.map((h) => h.title), ...subHeading.map((h) => h.title)]
      subHeading.push({ title: block.text, depth: effectiveDepth })
      return { ...block, headingPath }
    }

    const headingPath = [...tocStack.map((h) => h.title), ...subHeading.map((h) => h.title)]
    return { ...block, headingPath }
  })

  return {
    ...normalized,
    blocks,
    outline,
    markdown: renderBlockMarkdown(blocks),
  }
}

function normalizeTitleForCompare(value: string): string {
  return value.replace(/\s+/g, ' ').trim().toLowerCase()
}

interface ParsedXhtmlBlock {
  readonly block: RawStudyBlock
  readonly anchorIds: readonly string[]
}

/**
 * Parse semantic block-level XHTML without executing scripts or applying
 * publisher CSS. The order of matched block elements is the document order.
 */
export function parseXhtmlBlocks(
  xhtml: string,
  documentPath: string,
  logicalPage: number,
  chapterLabel: string,
  readerHref = documentPath,
): RawStudyBlock[] {
  return parseXhtmlBlocksDetailed(xhtml, documentPath, logicalPage, chapterLabel, readerHref).map(
    (entry) => entry.block,
  )
}

function parseXhtmlBlocksDetailed(
  xhtml: string,
  documentPath: string,
  logicalPage: number,
  chapterLabel: string,
  readerHref = documentPath,
  pageList: ReadonlyMap<string, string> = new Map(),
  hasToc = false,
): ParsedXhtmlBlock[] {
  const document = parse(xhtml, { sourceCodeLocationInfo: true })
  const body = findElement(document, 'body') ?? document
  const candidates: {
    readonly index: number
    readonly block: RawStudyBlock
    readonly anchorIds: readonly string[]
  }[] = []
  const consumedImages = new Set<EpubElement>()
  let hasHeading = false
  let hasDocumentRootHeading = false

  const semanticEntries = collectSemanticBlocks(body, documentPath, pageList)

  for (const { element, anchorIds, printPage } of semanticEntries) {
    const tag = element.tagName.toLowerCase()
    const source = element.sourceCodeLocation
    const makeLocator = (loc = source, fragment = anchorIds[0]) =>
      loc === undefined || loc === null
        ? undefined
        : {
            kind: 'epub-xhtml' as const,
            href: readerHref,
            spineIndex: logicalPage - 1,
            startOffset: loc.startOffset,
            endOffset: loc.endOffset,
            ...(fragment !== undefined ? { fragment } : {}),
            ...(printPage !== undefined ? { printPage } : {}),
          }

    if (tag === 'figure') {
      const imgs = descendantElements(element).filter(
        (el) => el.tagName.toLowerCase() === 'img' || el.tagName.toLowerCase() === 'image',
      )
      if (imgs.length > 0) {
        const captionEl = descendantElements(element).find((el) => el.tagName.toLowerCase() === 'figcaption')
        const captionText = captionEl ? semanticNodeText(captionEl) : ''
        for (let idx = 0; idx < imgs.length; idx += 1) {
          const img = imgs[idx]!
          const src = attribute(img, 'src') ?? attribute(img, 'href') ?? attribute(img, 'xlink:href')
          if (src === undefined || /^(?:data:|https?:|javascript:)/i.test(src)) continue
          consumedImages.add(img)
          const alt = attribute(img, 'alt') ?? attribute(img, 'aria-label') ?? ''
          const text = captionText || alt
          const sourceLocator = makeLocator(img.sourceCodeLocation ?? source, idx === 0 ? anchorIds[0] : undefined)
          candidates.push({
            index: img.sourceCodeLocation?.startOffset ?? source?.startOffset ?? candidates.length,
            anchorIds: idx === 0 ? anchorIds : [],
            block: {
              type: 'image',
              page: logicalPage,
              providerPageIndex: logicalPage - 1,
              text,
              assetPath: resolveContainerPath(posix.dirname(documentPath), src),
              ...(sourceLocator !== undefined ? { sourceLocator } : {}),
            },
          })
        }
        continue
      }
    }

    const text = tag === 'math' ? mathNodeText(element) : semanticNodeText(element)
    if (text === '') continue
    let block: RawStudyBlock
    const sourceLocator = makeLocator()
    if (isHeadingElement(element)) {
      hasHeading = true
      const naturalLevel = /^h[1-6]$/.test(tag) ? Number(tag.slice(1)) : 2
      // Without an external TOC, each spine resource's first heading restarts the outline stack.
      const headingLevel = hasToc || hasDocumentRootHeading ? naturalLevel : 1
      hasDocumentRootHeading = true
      block = {
        type: 'title',
        page: logicalPage,
        providerPageIndex: logicalPage - 1,
        text,
        headingLevel,
        ...(sourceLocator !== undefined ? { sourceLocator } : {}),
      }
    } else if (tag === 'ul' || tag === 'ol') {
      const items = directChildElements(element, 'li')
        .map(
          (item, index) =>
            `${tag === 'ol' ? `${index + 1}.` : '•'} ${semanticNodeTextExcluding(item, new Set(['ul', 'ol']))}`,
        )
        .filter((item) => !/^(?:•|\d+[.])\s*$/.test(item))
      block = {
        type: 'list',
        page: logicalPage,
        providerPageIndex: logicalPage - 1,
        text: items.join('\n') || text,
        ...(sourceLocator !== undefined ? { sourceLocator } : {}),
      }
    } else if (tag === 'pre') {
      block = {
        type: 'code',
        page: logicalPage,
        providerPageIndex: logicalPage - 1,
        text,
        ...(sourceLocator !== undefined ? { sourceLocator } : {}),
      }
    } else if (tag === 'table') {
      block = {
        type: 'table',
        page: logicalPage,
        providerPageIndex: logicalPage - 1,
        text,
        ...(sourceLocator !== undefined ? { sourceLocator } : {}),
      }
    } else if (
      tag === 'math' ||
      /(?:^|\s)(?:math|equation|formula)(?:\s|$)/i.test(attribute(element, 'class') ?? '')
    ) {
      block = {
        type: 'equation',
        page: logicalPage,
        providerPageIndex: logicalPage - 1,
        text,
        ...(sourceLocator !== undefined ? { sourceLocator } : {}),
      }
    } else if (
      tag === 'aside' ||
      /(?:^|\s)(?:footnote|endnote|rearnote)(?:\s|$)/i.test(attribute(element, 'epub:type') ?? '')
    ) {
      block = {
        type: 'footnote',
        page: logicalPage,
        providerPageIndex: logicalPage - 1,
        text,
        ...(sourceLocator !== undefined ? { sourceLocator } : {}),
      }
    } else if (tag === 'blockquote') {
      block = {
        type: 'other',
        page: logicalPage,
        providerPageIndex: logicalPage - 1,
        text,
        ...(sourceLocator !== undefined ? { sourceLocator } : {}),
      }
    } else {
      block = {
        type: 'paragraph',
        page: logicalPage,
        providerPageIndex: logicalPage - 1,
        text,
        ...(sourceLocator !== undefined ? { sourceLocator } : {}),
      }
    }
    candidates.push({
      index: element.sourceCodeLocation?.startOffset ?? candidates.length,
      block,
      anchorIds,
    })
  }

  for (const element of descendantElements(body)) {
    if (consumedImages.has(element)) continue
    const tag = element.tagName.toLowerCase()
    if (tag !== 'img' && tag !== 'image') continue
    const src = attribute(element, 'src') ?? attribute(element, 'href') ?? attribute(element, 'xlink:href')
    if (src === undefined || /^(?:data:|https?:|javascript:)/i.test(src)) continue
    const alt = attribute(element, 'alt') ?? attribute(element, 'aria-label') ?? ''
    const imgId = attribute(element, 'id')
    const source = element.sourceCodeLocation
    const sourceLocator =
      source === undefined || source === null
        ? undefined
        : {
            kind: 'epub-xhtml' as const,
            href: readerHref,
            spineIndex: logicalPage - 1,
            startOffset: source.startOffset,
            endOffset: source.endOffset,
            ...(imgId !== undefined ? { fragment: imgId } : {}),
          }
    candidates.push({
      index: element.sourceCodeLocation?.startOffset ?? candidates.length,
      anchorIds: imgId !== undefined ? [imgId] : [],
      block: {
        type: 'image',
        page: logicalPage,
        providerPageIndex: logicalPage - 1,
        text: alt,
        assetPath: resolveContainerPath(posix.dirname(documentPath), src),
        ...(sourceLocator !== undefined ? { sourceLocator } : {}),
      },
    })
  }

  candidates.sort((left, right) => left.index - right.index)
  const blocks: ParsedXhtmlBlock[] = candidates.map((candidate) => ({
    block: candidate.block,
    anchorIds: candidate.anchorIds,
  }))
  if (!hasHeading && chapterLabel.trim() !== '') {
    blocks.unshift({
      block: {
        type: 'title',
        page: logicalPage,
        providerPageIndex: logicalPage - 1,
        text: chapterLabel,
        headingLevel: 1,
        sourceLocator: {
          kind: 'epub-xhtml',
          href: readerHref,
          spineIndex: logicalPage - 1,
          startOffset: 0,
          endOffset: 0,
        },
      },
      anchorIds: [],
    })
  }
  if (blocks.length === 0) {
    const fallback = semanticNodeText(body)
    if (fallback !== '') {
      blocks.push({
        block: {
          type: 'title',
          page: logicalPage,
          providerPageIndex: logicalPage - 1,
          text: chapterLabel,
          headingLevel: 1,
        },
        anchorIds: [],
      })
      blocks.push({
        block: {
          type: 'paragraph',
          page: logicalPage,
          providerPageIndex: logicalPage - 1,
          text: fallback,
        },
        anchorIds: [],
      })
    }
  }
  return blocks
}

type EpubNode = DefaultTreeAdapterTypes.Node
type EpubElement = DefaultTreeAdapterTypes.Element

const EXPLICIT_BLOCK_TAGS = new Set([
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'p',
  'ul',
  'ol',
  'blockquote',
  'pre',
  'table',
  'math',
  'figure',
  'dd',
  'dt',
  'aside',
])
const FALLBACK_BLOCK_TAGS = new Set(['div', 'section', 'article', 'aside'])
const IGNORED_CONTENT_TAGS = new Set(['script', 'style', 'noscript', 'audio', 'video', 'form', 'svg'])

function isElement(node: EpubNode): node is EpubElement {
  return 'tagName' in node
}

function childNodes(node: EpubNode): readonly EpubNode[] {
  return 'childNodes' in node ? node.childNodes : []
}

function findElement(node: EpubNode, tagName: string): EpubElement | undefined {
  if (isElement(node) && node.tagName === tagName) return node
  for (const child of childNodes(node)) {
    const found = findElement(child, tagName)
    if (found !== undefined) return found
  }
  return undefined
}

function descendantElements(node: EpubNode): EpubElement[] {
  const elements: EpubElement[] = []
  for (const child of childNodes(node)) {
    if (isElement(child)) elements.push(child)
    elements.push(...descendantElements(child))
  }
  return elements
}

function directChildElements(node: EpubElement, tagName: string): EpubElement[] {
  return node.childNodes.filter(
    (child): child is EpubElement => isElement(child) && child.tagName.toLowerCase() === tagName,
  )
}

function extractPageBreakLabel(
  element: EpubElement,
  documentPath: string,
  pageList: ReadonlyMap<string, string>,
): string | undefined {
  const epubType = attribute(element, 'epub:type') ?? attribute(element, 'type') ?? ''
  const role = (attribute(element, 'role') ?? '').toLowerCase()
  const isPageBreak = /(?:^|\s)pagebreak(?:\s|$)/i.test(epubType) || role === 'doc-pagebreak'
  const id = attribute(element, 'id')
  if (id !== undefined) {
    const fromList = pageList.get(`${documentPath}#${id}`)
    if (fromList !== undefined) return fromList
  }
  if (!isPageBreak) return undefined
  const label = attribute(element, 'title') ?? attribute(element, 'aria-label') ?? semanticNodeText(element)
  return label.trim() !== '' ? label.trim() : undefined
}

function collectSemanticBlocks(
  root: EpubNode,
  documentPath: string,
  pageList: ReadonlyMap<string, string>,
): { readonly element: EpubElement; readonly anchorIds: readonly string[]; readonly printPage?: string }[] {
  const blocks: {
    readonly element: EpubElement
    readonly anchorIds: readonly string[]
    readonly printPage?: string
  }[] = []
  let pendingIds: string[] = []
  let activePrintPage: string | undefined = pageList.get(documentPath)

  const collectDescendantIdsAndPageBreaks = (element: EpubElement): string[] => {
    const ids: string[] = []
    const ownId = attribute(element, 'id')
    if (ownId !== undefined && ownId.trim() !== '') ids.push(ownId.trim())
    const ownPage = extractPageBreakLabel(element, documentPath, pageList)
    if (ownPage !== undefined) activePrintPage = ownPage
    for (const desc of descendantElements(element)) {
      const descId = attribute(desc, 'id')
      if (descId !== undefined && descId.trim() !== '') ids.push(descId.trim())
      const descPage = extractPageBreakLabel(desc, documentPath, pageList)
      if (descPage !== undefined) activePrintPage = descPage
    }
    return ids
  }

  const emitBlock = (element: EpubElement): void => {
    const ids = [...new Set([...pendingIds, ...collectDescendantIdsAndPageBreaks(element)])]
    pendingIds = []
    blocks.push({
      element,
      anchorIds: ids,
      ...(activePrintPage !== undefined ? { printPage: activePrintPage } : {}),
    })
  }

  const visit = (node: EpubNode): void => {
    if (!isElement(node)) return
    const tag = node.tagName.toLowerCase()
    if (IGNORED_CONTENT_TAGS.has(tag)) return
    const pb = extractPageBreakLabel(node, documentPath, pageList)
    if (pb !== undefined) activePrintPage = pb
    if (EXPLICIT_BLOCK_TAGS.has(tag)) {
      emitBlock(node)
      return
    }
    if (FALLBACK_BLOCK_TAGS.has(tag) && !hasDescendantBlock(node)) {
      if (semanticNodeText(node) !== '') {
        emitBlock(node)
        return
      }
    }
    const id = attribute(node, 'id')
    if (id !== undefined && id.trim() !== '') pendingIds.push(id.trim())
    for (const child of node.childNodes) visit(child)
  }

  if (isElement(root)) {
    const rootId = attribute(root, 'id')
    if (rootId !== undefined && rootId.trim() !== '') pendingIds.push(rootId.trim())
  }
  for (const child of childNodes(root)) visit(child)
  return blocks
}

function mathNodeText(element: EpubElement): string {
  const alt = attribute(element, 'alttext')?.trim()
  if (alt !== undefined && alt !== '') return alt
  const annotations = descendantElements(element).filter((el) => el.tagName.toLowerCase() === 'annotation')
  const texAnnotation =
    annotations.find((el) => /tex|latex/i.test(attribute(el, 'encoding') ?? '')) ?? annotations[0]
  if (texAnnotation !== undefined) {
    const tex = semanticNodeText(texAnnotation)
    if (tex !== '') return tex
  }
  return semanticNodeText(element)
}

function hasDescendantBlock(element: EpubElement): boolean {
  for (const child of element.childNodes) {
    if (!isElement(child)) continue
    const tag = child.tagName.toLowerCase()
    if (EXPLICIT_BLOCK_TAGS.has(tag) || FALLBACK_BLOCK_TAGS.has(tag)) return true
    if (hasDescendantBlock(child)) return true
  }
  return false
}

function isHeadingElement(element: EpubElement): boolean {
  if (/^h[1-6]$/.test(element.tagName)) return true
  if (attribute(element, 'role')?.toLowerCase() === 'heading') return true
  const epubType = attribute(element, 'epub:type') ?? attribute(element, 'type') ?? ''
  if (/(?:^|\s)(?:chapter|part|title|subtitle)(?:\s|$)/i.test(epubType)) return true
  const className = attribute(element, 'class') ?? ''
  return /(?:^|\s)(?:fmtit|niv\d+tit|chapter[-_]?title|section[-_]?title|heading)(?:\s|$)/i.test(className)
}

function attribute(element: EpubElement, name: string): string | undefined {
  return element.attrs.find((candidate) => candidate.name.toLowerCase() === name.toLowerCase())?.value
}

function semanticNodeText(node: EpubNode): string {
  if (isElement(node) && node.tagName === 'table') {
    const rows = descendantElements(node)
      .filter((element) => element.tagName === 'tr')
      .map((row) =>
        descendantElements(row)
          .filter((cell) => cell.tagName === 'td' || cell.tagName === 'th')
          .map((cell) => normalizeExtractedText(textContent(cell)))
          .filter(Boolean)
          .join(' | '),
      )
      .filter(Boolean)
    if (rows.length > 0) return rows.join('\n')
  }
  return normalizeExtractedText(textContent(node))
}

function semanticNodeTextExcluding(node: EpubNode, excluded: ReadonlySet<string>): string {
  const collect = (current: EpubNode): string => {
    if (isElement(current) && excluded.has(current.tagName.toLowerCase())) return ''
    if ('value' in current && typeof current.value === 'string') return current.value
    if (isElement(current) && current.tagName.toLowerCase() === 'br') return '\n'
    return childNodes(current).map(collect).join('')
  }
  return normalizeExtractedText(collect(node))
}

function textContent(node: EpubNode): string {
  if (node.nodeName === '#text' && 'value' in node) return node.value
  if (isElement(node)) {
    const tag = node.tagName.toLowerCase()
    if (IGNORED_CONTENT_TAGS.has(tag) || tag === 'rp') return ''
    if (tag === 'math') {
      const tex = mathNodeText(node).trim()
      if (!tex) return ''
      if (tex.startsWith('$') || tex.startsWith('\\(') || tex.startsWith('\\[')) return ` ${tex} `
      return attribute(node, 'display') === 'block' ? ` $$${tex}$$ ` : ` $${tex}$ `
    }
    if (tag === 'br' || tag === 'hr') return '\n'
    if (tag === 'rt') return ` (${node.childNodes.map(textContent).join('')}) `
  }
  return childNodes(node).map(textContent).join('')
}

function normalizeExtractedText(value: string): string {
  return value
    .replace(/\r\n?/g, '\n')
    .replace(/[\t \u00a0]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

function matchingStartTags(markup: string, localName: string): string[] {
  const expression = new RegExp(`<(?:[\\w.-]+:)?${localName}\\b[^>]*>`, 'gi')
  return [...markup.matchAll(expression)].map((match) => match[0])
}

function attributeOfFirst(markup: string, localName: string, attribute: string): string | undefined {
  const tag = matchingStartTags(markup, localName)[0]
  return tag === undefined ? undefined : readAttribute(tag, attribute)
}

function readAttribute(tag: string, name: string): string | undefined {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const quoted = new RegExp(`(?:^|\\s)${escaped}\\s*=\\s*(["'])(.*?)\\1`, 'i').exec(tag)
  if (quoted !== null) return decodeEntities(quoted[2] ?? '')
  const bare = new RegExp(`(?:^|\\s)${escaped}\\s*=\\s*([^\\s>]+)`, 'i').exec(tag)
  return bare === null ? undefined : decodeEntities(bare[1] ?? '')
}

function textOfFirst(markup: string, localName: string): string | undefined {
  const expression = new RegExp(
    `<(?:[\\w.-]+:)?${localName}\\b[^>]*>([\\s\\S]*?)<\\/(?:[\\w.-]+:)?${localName}\\s*>`,
    'i',
  )
  return expression.exec(markup)?.[1]
}

function textsOf(markup: string, localName: string): readonly string[] {
  const expression = new RegExp(
    `<(?:[\\w.-]+:)?${localName}\\b[^>]*>([\\s\\S]*?)<\\/(?:[\\w.-]+:)?${localName}\\s*>`,
    'gi',
  )
  return [
    ...new Set(
      [...markup.matchAll(expression)]
        .map((match) => decodeEntities(stripMarkup(match[1] ?? '')).trim())
        .filter((value) => value !== ''),
    ),
  ]
}

function resolveContainerPath(baseDir: string, rawHref: string): string {
  const withoutFragment = rawHref.split('#', 1)[0]?.split('?', 1)[0] ?? ''
  let decoded: string
  try {
    decoded = decodeURIComponent(withoutFragment)
  } catch {
    decoded = withoutFragment
  }
  const normalized = posix.normalize(posix.join(baseDir, decoded)).replace(/^\.\//, '')
  return validateEntryName(normalized)
}

/** Keep a safe OPF-relative href for epub.js while separately resolving ZIP lookup paths. */
function normalizeReaderHref(opfDir: string, rawHref: string): string {
  const withoutSuffix = rawHref.split('#', 1)[0]?.split('?', 1)[0] ?? ''
  let decoded: string
  try {
    decoded = decodeURIComponent(withoutSuffix)
  } catch {
    decoded = withoutSuffix
  }
  if (
    decoded === '' ||
    decoded.startsWith('/') ||
    decoded.startsWith('\\') ||
    /^[a-z][a-z0-9+.-]*:/i.test(decoded)
  ) {
    throw new StudyError('EPUB manifest href is unsafe', 'EPUB_MANIFEST_INVALID')
  }
  const normalized = posix.normalize(decoded).replace(/^\.\//, '')
  // Resolve once solely to prove that a legal OPF-relative ../ path remains
  // inside the archive; the returned reader href deliberately stays relative.
  resolveContainerPath(opfDir, normalized)
  return normalized
}

function stripMarkup(markup: string): string {
  return markup
    .replace(/<rp\b[^>]*>[\s\S]*?<\/rp\s*>/gi, '')
    .replace(/<rt\b[^>]*>([\s\S]*?)<\/rt\s*>/gi, ' ($1) ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/[\t\r ]+/g, ' ')
    .replace(/\s*\n\s*/g, '\n')
}

/** Decode XML/HTML character references needed by EPUB metadata and XHTML. */
export function decodeEntities(text: string): string {
  if (!text.includes('&')) return text
  // Encode angle brackets so parseFragment decodes entities without interpreting markup.
  const safe = text.replace(/</g, '\u0000LT\u0000').replace(/>/g, '\u0000GT\u0000')
  const frag = parseFragment(safe)
  const decoded = frag.childNodes
    .map((node) => (node.nodeName === '#text' && 'value' in node ? node.value : ''))
    .join('')
  return decoded.replace(/\u0000LT\u0000/g, '<').replace(/\u0000GT\u0000/g, '>')
}

function isXhtml(mediaType: string, path: string): boolean {
  return mediaType === 'application/xhtml+xml' || mediaType === 'text/html' || /\.x?html?$/i.test(path)
}

function looksLikeImage(path: string): boolean {
  return ['.jpg', '.jpeg', '.png', '.gif', '.svg', '.webp', '.bmp', '.tif', '.tiff'].includes(
    extname(path).toLowerCase(),
  )
}

function humanizeFileName(path: string): string {
  const name = basename(path, extname(path)).replace(/[_-]+/g, ' ').trim()
  return name === '' ? '未命名章节' : name
}
