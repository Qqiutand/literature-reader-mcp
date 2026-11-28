import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { ZipFile } from 'yazl'
import { Store } from '../src/store.ts'
import { Files } from '../src/importer.ts'
import { canonicalizeBlockDrafts } from '../src/vendor/dsh/extraction/canonicalizer.ts'
export async function temp() {
  return mkdtemp(join(tmpdir(), 'literature-reader-test-'))
}
export async function fixture() {
  const root = await temp(),
    store = new Store(root),
    files = new Files(root)
  await files.init()
  return { root, store, files }
}
export function add(store: Store, name = 'Example', text = 'Probability and random variables.') {
  const d = store.addDocument({
    filename: name + '.epub',
    format: 'epub',
    hash: createHash('sha256').update(name).digest('hex'),
    folderId: null,
    setIds: [],
  }).document
  store.publish(
    d.id,
    canonicalizeBlockDrafts([
      { type: 'title', page: 1, providerPageIndex: 0, text: 'Introduction', headingLevel: 1 },
      { type: 'paragraph', page: 1, providerPageIndex: 0, text },
    ]),
  )
  return store.document(d.id)
}
export async function zip(entries: Record<string, string | Buffer>) {
  const zip = new ZipFile()
  for (const [name, content] of Object.entries(entries)) zip.addBuffer(Buffer.from(content), name)
  const chunks: Buffer[] = []
  const promise = new Promise<Buffer>((resolve, reject) => {
    zip.outputStream.on('data', (c: Buffer) => chunks.push(c))
    zip.outputStream.on('end', () => resolve(Buffer.concat(chunks)))
    zip.outputStream.on('error', reject)
  })
  zip.end()
  return promise
}
export async function epub() {
  return zip({
    mimetype: 'application/epub+zip',
    'META-INF/container.xml':
      '<?xml version="1.0"?><container><rootfiles><rootfile full-path="OEBPS/book.opf"/></rootfiles></container>',
    'OEBPS/book.opf':
      '<?xml version="1.0"?><package version="3.0" xmlns="http://www.idpf.org/2007/opf"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Example EPUB</dc:title><dc:creator>Test Author</dc:creator><dc:language>en</dc:language><dc:identifier id="id">test-book</dc:identifier></metadata><manifest><item id="chapter" href="chapter.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="chapter"/></spine></package>',
    'OEBPS/chapter.xhtml':
      '<html xmlns="http://www.w3.org/1999/xhtml"><head><title>Chapter One</title></head><body><h1>Probability</h1><p>A random variable is a measurable function. 概率论研究随机现象。</p></body></html>',
  })
}
export async function ingest(store: Store, files: Files, bytes: Buffer, name: string) {
  const h = createHash('sha256').update(bytes).digest('hex')
  await writeFile(files.original(h), bytes)
  return store.addDocument({
    filename: name,
    format: name.endsWith('.pdf') ? 'pdf' : 'epub',
    hash: h,
    folderId: null,
    setIds: [],
  }).document
}
