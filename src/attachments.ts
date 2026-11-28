import { readFile } from 'node:fs/promises'
import type { Readable } from 'node:stream'
import { extname } from 'node:path'
import { Files } from './importer.ts'
import { Store } from './store.ts'
import { AppError } from './types.ts'

const formats: Record<string, string> = {
  '.pdf': 'application/pdf',
  '.epub': 'application/epub+zip',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.md': 'text/markdown',
  '.markdown': 'text/markdown',
  '.txt': 'text/plain',
}
export const publicAttachment = (a: {
  id: string
  document_id: string
  name: string
  media_type: string
  size: number
  created_at: number
  parsed_document_id?: string | null
  state?: string
}) => ({
  attachmentRef: a.id,
  documentRef: a.document_id,
  name: a.name,
  mediaType: a.media_type,
  size: a.size,
  createdAt: a.created_at,
  textReadable: a.media_type.startsWith('text/') || (a.state === 'ready' && !!a.parsed_document_id),
  parseState: a.state ?? (a.parsed_document_id ? 'queued' : 'ready'),
  isSourceDocument: false,
})
export async function receiveAttachment(
  store: Store,
  files: Files,
  docId: string,
  name: string,
  stream: Readable,
) {
  store.document(docId)
  if (!name || name.length > 500 || /[\x00-\x1f/\\]/.test(name))
    throw new AppError('INVALID_NAME', '附件名称无效')
  const type = formats[extname(name).toLowerCase()]
  if (!type)
    throw new AppError('UNSUPPORTED_FORMAT', '附件支持 PDF/EPUB、PNG/JPEG/WebP/GIF 图片和 Markdown/TXT 笔记')
  const upload = await files.receive(stream, type.startsWith('text/') ? 2 * 1024 ** 2 : 512 * 1024 ** 2)
  try {
    let text: string | null = null
    if (!upload.size) throw new AppError('EMPTY_FILE', '附件内容为空')
    if (type.startsWith('text/')) {
      try {
        text = new TextDecoder('utf-8', { fatal: true }).decode(await readFile(upload.tmp))
      } catch {
        throw new AppError('INVALID_TEXT', '笔记需要使用 UTF-8 编码')
      }
      if (text.includes('\0')) throw new AppError('INVALID_TEXT', '笔记包含二进制内容')
    } else {
      const p = upload.prefix
      const valid =
        type === 'application/pdf'
          ? p.subarray(0, 5).toString() === '%PDF-'
          : type === 'application/epub+zip'
            ? p.subarray(0, 4).equals(Buffer.from([80, 75, 3, 4]))
            : type === 'image/png'
              ? p.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
              : type === 'image/jpeg'
                ? p[0] === 255 && p[1] === 216 && p[2] === 255
                : type === 'image/gif'
                  ? /^GIF8[79]a/.test(p.toString())
                  : p.subarray(0, 4).toString() === 'RIFF' && p.subarray(8, 12).toString() === 'WEBP'
      if (!valid) throw new AppError('INVALID_FILE', '附件内容与文件扩展名不匹配')
    }
    const parsedFormat =
      type === 'application/pdf' ? 'pdf' : type === 'application/epub+zip' ? 'epub' : undefined
    await upload.commit(parsedFormat ? 'original' : 'attachment')
    const parsed = parsedFormat
      ? store.addDocument({
          filename: name,
          format: parsedFormat,
          hash: upload.hash,
          folderId: null,
          setIds: [],
          asAttachment: true,
        }).document
      : undefined
    const result = store.addAttachment(docId, {
      name,
      mediaType: type,
      hash: upload.hash,
      size: upload.size,
      text,
      parsedDocumentId: parsed?.id,
    })
    return {
      ...result,
      attachment: publicAttachment({ ...result.attachment, state: parsed?.state ?? 'ready' }),
    }
  } finally {
    await upload.discard()
  }
}
