#!/usr/bin/env node
/**
 * One-off repair for documents imported before MinerU v2 `image_source.path`
 * was read: images are on disk but no block or Markdown references them.
 *
 * EPUB documents are re-rendered from their existing blocks (no parsing cost).
 * PDF documents are rebuilt from the retained MinerU result ZIPs in `jobs/`,
 * so no MinerU quota is used. Run without `--apply` first to inspect the plan.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { Store } from '../src/store.ts'
import { Files, archiveLimits } from '../src/importer.ts'
import { normalizeArchive } from '../src/vendor/dsh/mineru/normalizer.ts'
import { canonicalizeBlockDrafts, renderBlockMarkdown } from '../src/vendor/dsh/extraction/canonicalizer.ts'

const args = process.argv.slice(2)
if (args.includes('--help')) {
  console.log(
    'Literature Reader 图片引用回填\n' +
      '  node --import tsx scripts/backfill-image-assets.ts [--apply] [--no-backup] [--data-dir 路径] [--report 文件]',
  )
  process.exit(0)
}
const value = (name: string) => {
  const index = args.indexOf(name)
  return index < 0 ? undefined : args[index + 1]
}
const apply = args.includes('--apply'),
  backup = !args.includes('--no-backup'),
  ignoreLock = args.includes('--ignore-lock'),
  dataDir =
    value('--data-dir') ?? process.env.LITERATURE_READER_DATA_DIR ?? join(homedir(), '.local/share/literature-reader'),
  only = value('--only'),
  reportPath = value('--report')

const lock = join(dataDir, 'service.lock')
if (existsSync(lock) && !ignoreLock) {
  const pid = Number(readFileSync(lock, 'utf8'))
  let running = false
  try {
    process.kill(pid, 0)
    // PID reuse and sandbox PID namespaces make `kill(pid, 0)` alone unreliable.
    const cmdline = readFileSync(`/proc/${pid}/cmdline`, 'utf8')
    running = /literature-reader|src\/main\.ts/.test(cmdline)
  } catch (error) {
    running = (error as NodeJS.ErrnoException).code === 'EPERM'
  }
  if (running) {
    console.error(`数据目录正在被服务进程 ${pid} 使用，请先停止服务再运行回填。`)
    process.exit(1)
  }
}

interface JobRecord {
  id: string
  documentId: string
  parts: { pageOffset: number }[]
}

const store = new Store(dataDir),
  files = new Files(dataDir),
  jobs = new Map<string, JobRecord>()
await files.init()
for (const row of store.all<{ id: string; data: string }>('SELECT id,data FROM jobs')) {
  const job = JSON.parse(row.data)
  if (typeof job.documentId === 'string') jobs.set(job.documentId, { id: row.id, documentId: job.documentId, parts: job.parts ?? [] })
}

const report = {
  dataDir,
  mode: apply ? 'apply' : 'dry-run',
  epubRerendered: [] as { documentRef: string; title: string; images: number }[],
  pdfRebuilt: [] as { documentRef: string; title: string; images: number }[],
  skippedMissingArtifacts: [] as { documentRef: string; title: string }[],
  skippedNoImages: 0,
  alreadyReferenced: 0,
  emptyLinkDocuments: [] as { documentRef: string; title: string }[],
  failures: [] as { documentRef: string; title: string; error: string }[],
}

if (apply && backup) {
  const dir = join(dataDir, 'migration-backups')
  mkdirSync(dir, { recursive: true })
  const target = join(dir, `library-before-image-backfill-${new Date().toISOString().replace(/[:.]/g, '-')}.sqlite`)
  console.error(`备份数据库到 ${target}`)
  store.run(`VACUUM INTO '${target.replaceAll("'", "''")}'`)
}

for (const doc of store.listDocuments()) {
  if (only && doc.id !== only) continue
  if (doc.state !== 'ready') continue
  const current = store.get<{ markdown: string }>('SELECT markdown FROM content WHERE document_id=?', doc.id)
  if (!current) continue
  if (doc.format === 'epub') {
    const blocks = store.blocks(doc.id, 0, 1_000_000),
      images = blocks.filter((block) => block.type === 'image' && String(block.assetPath ?? '').startsWith('sha256/'))
    if (images.length === 0) continue
    const markdown = renderBlockMarkdown(blocks)
    if (markdown === current.markdown) continue
    if (apply) store.run('UPDATE content SET markdown=? WHERE document_id=?', markdown, doc.id)
    report.epubRerendered.push({ documentRef: doc.id, title: doc.title, images: images.length })
    continue
  }
  if (store.assetPaths(doc.id).length > 0) {
    report.alreadyReferenced++
    continue
  }
  if (/!\[[^\]]*\]\(\)/.test(current.markdown)) report.emptyLinkDocuments.push({ documentRef: doc.id, title: doc.title })
  const job = jobs.get(doc.id)
  const archives = job ? job.parts.map((_, index) => files.job(job.id, `result-${index}.zip`)) : []
  if (!job || archives.length === 0 || !archives.every((path) => existsSync(path))) {
    report.skippedMissingArtifacts.push({ documentRef: doc.id, title: doc.title })
    continue
  }
  try {
    // Scan first without writing, so documents whose MinerU output references no
    // images keep their blocks, version and summaries untouched.
    let images = 0
    for (const archive of archives) {
      let preview = 0
      const scanned = await normalizeArchive(archive, archiveLimits, async () => {
        preview++
        return `sha256/${preview.toString(16).padStart(64, '0')}`
      })
      images += scanned.blocks.filter(
        (block) => block.type === 'image' && String(block.assetPath ?? '').startsWith('sha256/'),
      ).length
    }
    if (images === 0) {
      report.skippedNoImages++
      continue
    }
    if (apply) {
      const drafts: any[] = [],
        assets = new Map()
      for (let index = 0; index < archives.length; index++) {
        const normalized = await normalizeArchive(archives[index], archiveLimits, (bytes) => files.asset(bytes))
        for (const block of normalized.blocks) {
          drafts.push({
            ...block,
            page: block.page > 0 ? block.page + job.parts[index].pageOffset : 0,
            providerPageIndex:
              block.providerPageIndex >= 0 ? block.providerPageIndex + job.parts[index].pageOffset : -1,
            headingLevel: block.type === 'title' ? block.headingPath.length + 1 : undefined,
          })
        }
        for (const [key, blob] of normalized.assets) assets.set(`${index}/${key}`, blob)
      }
      store.publish(doc.id, canonicalizeBlockDrafts(drafts, assets))
    }
    report.pdfRebuilt.push({ documentRef: doc.id, title: doc.title, images })
    console.error(`${apply ? '已重建' : '将重建'} ${doc.title}（${images} 张图片）`)
  } catch (error) {
    report.failures.push({ documentRef: doc.id, title: doc.title, error: (error as Error).message })
    console.error(`失败 ${doc.title}：${(error as Error).message}`)
  }
}
store.close()

const json = JSON.stringify(report, null, 2)
if (reportPath) writeFileSync(reportPath, json + '\n')
console.log(json)
console.log(
  `\n${report.mode}：EPUB 重渲染 ${report.epubRerendered.length}，PDF 重建 ${report.pdfRebuilt.length}，` +
    `无图片跳过 ${report.skippedNoImages}，缺解析产物 ${report.skippedMissingArtifacts.length}，` +
    `已修复 ${report.alreadyReferenced}，失败 ${report.failures.length}`,
)
