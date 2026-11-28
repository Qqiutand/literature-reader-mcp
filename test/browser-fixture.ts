/** Optional local smoke-test fixtures. Never uses a user's library or MinerU token. */
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { PDFDocument, StandardFonts } from 'pdf-lib'
import { Store } from '../src/store.ts'
import { Files } from '../src/importer.ts'
import { epub, ingest } from './helpers.ts'
import { canonicalizeBlockDrafts } from '../src/vendor/dsh/extraction/canonicalizer.ts'
const root = process.argv[2]
if (!root?.startsWith('/tmp/literature-reader-ui.'))
  throw new Error('Fixture data must use a dedicated /tmp/literature-reader-ui.* folder')
const store = new Store(root),
  files = new Files(root)
await files.init()
const e = await epub()
await writeFile(join(root, 'example.epub'), e)
const pdf = await PDFDocument.create(),
  font = await pdf.embedFont(StandardFonts.TimesRoman)
for (let i = 0; i < 3; i++) {
  const p = pdf.addPage([595, 842])
  p.drawText(i === 0 ? 'Notes on Probability' : `Chapter ${i}`, { x: 65, y: 735, size: 27, font })
  p.drawText('A small example document for testing Literature Reader.', { x: 65, y: 675, size: 13, font })
  p.drawText('Imported documents, reading sets, and scoped MCP access.', { x: 65, y: 648, size: 13, font })
  p.drawText(String(i + 1), { x: 290, y: 45, size: 11, font })
}
const bytes = Buffer.from(await pdf.save())
await writeFile(join(root, 'example.pdf'), bytes)
const d = await ingest(store, files, bytes, 'Notes on Probability.pdf')
store.publish(
  d.id,
  canonicalizeBlockDrafts([
    { type: 'title', text: 'Notes on Probability', page: 1, providerPageIndex: 0, headingLevel: 1 },
    {
      type: 'paragraph',
      text: 'This example introduces random variables, expectation, and convergence. 这是用于测试的示例文献，不包含个人书库内容。',
      page: 1,
      providerPageIndex: 0,
    },
    { type: 'title', text: 'Convergence', page: 2, providerPageIndex: 1, headingLevel: 1 },
    {
      type: 'paragraph',
      text: 'Convergence in probability and almost sure convergence are different notions.',
      page: 2,
      providerPageIndex: 1,
    },
  ]),
)
const job = store.jobs()[0]
job.state = 'ready'
job.stage = '测试数据已准备'
store.saveJob(job)
const folder = store.createFolder('概率论', null)
store.move(d.id, folder.id)
const set = store.saveSet(null, '概率论阅读', [d.id]),
  key = store.saveKey(null, '示例整理密钥', ['read', 'rename', 'summary', 'organize'], [set.id])
store.propose(
  key.id,
  [
    { kind: 'create_folder', temporaryRef: 'new_basics', name: '基础概念', parentRef: folder.id },
    { kind: 'move_document', documentRef: d.id, folderRef: 'new_basics' },
  ],
  '用于验证审批交互的示例方案',
)
store.close()
console.log('Browser test fixtures prepared.')
