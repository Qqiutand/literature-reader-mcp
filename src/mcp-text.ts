/**
 * Human- and model-readable text for the reading tools.
 *
 * `content` is what a person or a model actually reads, so it must be the text
 * itself: real newlines, real headings, no per-block ids, bounding boxes or
 * page-provider indices. Machine-readable detail stays in `structuredContent`.
 */
import { readFile } from 'node:fs/promises'
import { AppError } from './types.ts'
import type { OutlineItem, StudyBlock } from './vendor/dsh/study/types.ts'

const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim()
const size = (n: number) =>
  n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.round(n / 1024)} KB`

/** Blocks -> prose. Headings become real `#` headings, page/chapter changes become one marker line. */
function blocksToText(blocks: readonly StudyBlock[]): string {
  const chunks: string[] = []
  let marker: string | undefined
  for (const b of blocks) {
    const text = b.text ?? ''
    // Uncaptioned images still carry a retrievable asset, including earlier subfigures.
    if (!text.trim() && b.type !== 'image') continue
    const nextMarker =
      b.sourceLocator?.kind === 'epub-xhtml'
        ? b.sourceLocator.printPage
          ? `[p.${b.sourceLocator.printPage}]`
          : b.page
            ? `[ch.${b.page}]`
            : undefined
        : b.page
          ? `[p.${b.page}]`
          : undefined
    if (nextMarker && nextMarker !== marker) {
      chunks.push(nextMarker)
      marker = nextMarker
    }
    switch (b.type) {
      case 'title': {
        // headingPath lists ancestors only, so the block's own level is one deeper.
        const depth = Math.min((b.headingPath?.length ?? 0) + 1, 6)
        chunks.push(`${'#'.repeat(depth)} ${oneLine(text)}`)
        break
      }
      case 'table':
        chunks.push('[表]\n' + text)
        break
      case 'equation':
        chunks.push('[公式] ' + oneLine(text))
        break
      case 'image':
        // Keep the asset handle so the caller can open the picture itself.
        chunks.push(
          '[图] ' + (oneLine(text) || '(无图题)') + (b.assetPath ? ` · assetRef=${b.assetPath}` : ''),
        )
        break
      case 'code':
        chunks.push('```\n' + text + '\n```')
        break
      case 'footnote':
        chunks.push('[注] ' + text)
        break
      default:
        chunks.push(text)
    }
  }
  return chunks.join('\n\n')
}

const blockCursor = (next: { startOrdinal: number; charOffset: number } | null | undefined) =>
  next ? `\n\n[未完 · 继续请传 startOrdinal=${next.startOrdinal} charOffset=${next.charOffset}]` : ''
const offsetCursor = (next: number | null | undefined) =>
  next != null ? `\n\n[未完 · 继续请传 offset=${next}]` : ''

function readPassage(d: any): string {
  const body = d.blocks?.length ? blocksToText(d.blocks) : '（本段没有可读正文）'
  return body + blockCursor(d.next)
}

function readAttachment(d: any): string {
  const body = d.blocks ? blocksToText(d.blocks) : (d.text ?? '')
  return `[附件] ${d.name}\n\n${body}` + (d.blocks ? blockCursor(d.next) : offsetCursor(d.nextOffset))
}

function exportMarkdown(d: any): string {
  const body = d.markdown ?? ''
  const end = d.charOffset + body.length
  const next = d.nextOffset != null ? ` · 继续请传 charOffset=${d.nextOffset}` : ' · 已到末尾'
  const head = [`[${d.title} · ${d.charOffset}–${end} / ${d.totalChars} 字符${next}]`]
  if (d.assets?.length) {
    head.push(`[图片 ${d.assets.length} 张，按相对路径写入]`)
    for (const a of d.assets)
      head.push(`  ${a.path}  ${a.mediaType}  ${size(a.size)}  assetRef=${a.assetRef}`)
  }
  return `${head.join('\n')}\n\n---\n\n${body}`
}

function outlineText(d: any): string {
  const doc = d.document ?? {}
  const out = [`[${doc.title} · ${doc.format} · ${doc.state} · v${doc.version}]`]
  if (d.attachment) out.push(`[附件] ${d.attachment.name}`)
  if (d.summary?.text) {
    out.push('', `## 概要（AI 生成，不是原文${d.summary.truncated ? '；已截断' : ''}）`, '', d.summary.text)
  }
  const items: readonly OutlineItem[] = d.outline?.items ?? []
  if (items.length) {
    out.push('', '## 目录')
    const isEpub = doc.format === 'epub'
    for (const it of items) {
      const loc = isEpub ? (it.printPage ? `p.${it.printPage}` : `ch.${it.page}`) : `p.${it.page}`
      const range =
        isEpub && it.endOrdinal != null
          ? `startOrdinal=${it.startOrdinal} endOrdinal=${it.endOrdinal}`
          : `startOrdinal=${it.startOrdinal}`
      out.push(`${'  '.repeat(Math.max((it.depth ?? 1) - 1, 0))}- ${loc} ${it.title} · ${range}`)
    }
  }
  if (d.outline?.nextOffset != null) out.push('', `[未完 · 继续请传 offset=${d.outline.nextOffset}]`)
  return out.join('\n')
}

function searchText(d: any): string {
  const results: any[] = d.results ?? []
  if (!results.length) return '[没有命中] 换更短的关键词再试。'
  const more = d.nextOffset != null ? ` · 继续请传 offset=${d.nextOffset}` : ''
  const out = [`[命中 ${results.length} 条${more}]`]
  results.forEach((r, i) => {
    const where: string[] = [r.title ?? '']
    if (r.sourceKind === 'attachment-note') where.push(`attachmentRef=${r.attachmentRef}`)
    else {
      if (r.page) where.push(`p.${r.page}`)
      if (r.startOrdinal != null) where.push(`startOrdinal=${r.startOrdinal}`)
    }
    where.push(r.documentRef)
    out.push('', `${i + 1}. ${where.filter(Boolean).join(' · ')}`)
    const adj: Array<{ position?: string; text?: string; truncated?: boolean }> = r.adjacentEquations ?? []
    for (const eq of adj) {
      if (eq.position === 'before') out.push(`   [公式] ${oneLine(eq.text ?? '')}${eq.truncated ? ' …' : ''}`)
    }
    out.push(`   ${oneLine(r.text ?? '')}${r.snippetTruncated ? ' …' : ''}`)
    for (const eq of adj) {
      if (eq.position !== 'before') out.push(`   [公式] ${oneLine(eq.text ?? '')}${eq.truncated ? ' …' : ''}`)
    }
  })
  return out.join('\n')
}

/**
 * Readable text for tools that return content a human or model reads.
 * Returns null for structured tools, which keep their JSON representation.
 */
export function renderToolText(name: string, data: any): string | null {
  switch (name) {
    case 'reader_read_passage':
      return readPassage(data)
    case 'reader_read_attachment':
      return readAttachment(data)
    case 'reader_export_markdown':
      return exportMarkdown(data)
    case 'reader_get_outline':
      return outlineText(data)
    case 'reader_search_passages':
      return searchText(data)
    case 'reader_get_figure':
      return figureText(data)
    default:
      return null
  }
}

/** One figure: caption, page and the local file a viewer can open. */
function figureText(d: any): string {
  const where = d.page ? ` · p.${d.page}` : ''
  return [
    `[图] ${oneLine(d.caption ?? '') || '(无图题)'}${where}`,
    `file=${d.file}`,
    `${d.mediaType} · ${size(d.size)} · assetRef=${d.assetRef}`,
    d.inline !== false
      ? '（图像内容已随本次结果返回）'
      : '用 view_image 或 read 打开上面的 file 即可看到图像。',
  ].join('\n')
}

export type ToolContent =
  | { type: 'text'; text: string }
  | { type: 'image'; data: string; mimeType: string }

/**
 * Content blocks for one tool result. Figures can carry the picture itself so a multimodal model
 * sees it without asking for a path; every other reading tool returns plain text.
 */
export async function renderToolContent(name: string, data: any): Promise<ToolContent[] | null> {
  if (name === 'reader_get_figure') {
    const text: ToolContent = { type: 'text', text: figureText(data) }
    if (data.inline === false) return [text]
    if (data.size > 1024 * 1024)
      throw new AppError(
        'ASSET_TOO_LARGE',
        `图片 ${Math.round(data.size / 1024)} KB 超过 1 MB 内联上限；改为 inline=false 的调用，再用 view_image 读取 file`,
        413,
      )
    const bytes = await readFile(data.file)
    return [{ type: 'image', data: bytes.toString('base64'), mimeType: data.mediaType }, text]
  }
  const text = renderToolText(name, data)
  return text === null ? null : [{ type: 'text', text }]
}
