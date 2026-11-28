import { createHash, randomBytes } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { access, copyFile, chmod, mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'
import { homedir } from 'node:os'
import { backup } from 'node:sqlite'
import { validateDataDirectory } from './data-directory.ts'
import { Store } from './store.ts'
import { Files } from './importer.ts'
import { AppError } from './types.ts'
import type { NormalizedDocument } from './vendor/dsh/extraction/canonicalizer.ts'

const digest = (value: string) => createHash('sha256').update(value).digest('hex')
async function fileHash(path: string) {
  const h = createHash('sha256')
  for await (const chunk of createReadStream(path)) h.update(chunk)
  return h.digest('hex')
}
function blobPath(root: string, key: string) {
  if (!/^sha256\/[a-f0-9]{64}$/.test(key)) throw new AppError('INVALID_SOURCE', '源书库包含无效文件引用')
  return join(root, 'blobs', key)
}
async function copyVerified(source: string, target: string, hash: string) {
  try {
    await access(target)
    if ((await fileHash(target)) !== hash)
      throw new AppError('CORRUPT_FILE', '目标目录已有文件校验失败，未覆盖')
    return
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  const tmp = target + '.migration-' + randomBytes(8).toString('hex')
  await copyFile(source, tmp)
  await chmod(tmp, 0o600)
  if ((await fileHash(tmp)) !== hash) throw new AppError('CORRUPT_FILE', '迁移文件校验失败；源库没有修改')
  await rename(tmp, target)
}

export async function migrateDsh(options: {
  dshHome: string
  dataDir: string
  dryRun?: boolean
  progress?: (s: string) => void
}) {
  const sourceHome = resolve(options.dshHome),
    target = await validateDataDirectory(options.dataDir)
  if (target === sourceHome || target.startsWith(sourceHome + '/'))
    throw new Error('目标目录不能位于 DSH 数据目录中')
  const raw = await readFile(join(sourceHome, 'storages/study_reader.json'), 'utf8')
  const tables = JSON.parse(raw).tables
  if (!tables?.sources || !tables?.revisions) throw new Error('未找到兼容的 DSH 书库')
  const values = (name: string): any[] => Object.values(tables[name] ?? {})
  const sources = values('sources'),
    sourceBlobs = join(sourceHome, 'study-reader')
  const folders = values('management_folders').filter((f) => f.kind === 'library')
  const sourceFolder = new Map(values('management_source_locations').map((x) => [x.sourceId, x.folderId]))
  const descriptors: { source: any; revision: any; assets: string[] }[] = []
  const requiredBlobs = new Set<string>()
  for (const source of sources) {
    const revision = tables.revisions[source.currentRevisionId]
    if (!revision || !['pdf', 'epub'].includes(source.format ?? revision.format))
      throw new Error('存在没有可用 PDF/EPUB 版本的文献，迁移尚未开始')
    for (const key of [revision.originalBlob, revision.blocksBlob, revision.markdownBlob])
      requiredBlobs.add(key)
    const blocks = (await readFile(blobPath(sourceBlobs, revision.blocksBlob), 'utf8'))
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line))
    if (
      blocks.length !== revision.blockCount ||
      blocks.some((b, i) => b.ordinal !== i || typeof b.text !== 'string')
    )
      throw new Error('源文献段落结构校验失败')
    const assets = [
      ...new Set<string>([...(revision.assetBlobs ?? []), ...blocks.map((b) => b.assetPath).filter(Boolean)]),
    ]
    assets.forEach((key) => requiredBlobs.add(key))
    descriptors.push({ source, revision, assets })
  }
  let bytes = 0
  for (const key of requiredBlobs) bytes += (await stat(blobPath(sourceBlobs, key))).size
  const readingSets: { identity: string; name: string; sourceIds: string[] }[] = values(
    'external_access',
  ).flatMap((connection) =>
    (
      connection.readingSets ?? [
        { setRef: connection.id, label: connection.label, sourceIds: connection.sourceIds },
      ]
    ).map((set: any) => ({
      identity: connection.id + '/' + set.setRef,
      name: (connection.revokedAt ? 'DSH 历史 · ' : '') + set.label,
      sourceIds: set.sourceIds as string[],
    })),
  )
  for (const defaults of values('workspace_defaults').filter((d) => d.active))
    readingSets.push({
      identity: 'workspace/' + defaults.workspacePath,
      name: 'DSH 工作区默认 · ' + basename(defaults.workspacePath),
      sourceIds: defaults.sourceIds,
    })
  const sourceIds = new Set(sources.map((s) => s.id))
  if (readingSets.some((set) => set.sourceIds.some((id) => !sourceIds.has(id))))
    throw new Error('书单中存在缺失文献，请先检查源书库')
  const report = {
    documents: sources.length,
    folders: folders.length,
    sets: readingSets.length,
    blobCount: requiredBlobs.size,
    bytes,
    imported: 0,
    reused: 0,
    sourceSnapshotHash: digest(raw),
  }
  if (options.dryRun) return report
  // Migrations are offline. Never race a running service or alter the source database.
  try {
    const pid = Number(await readFile(join(target, 'service.lock'), 'utf8'))
    if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error('目标服务锁无效，请先检查')
    try {
      process.kill(pid, 0)
      throw new Error('请先停止目标文献服务再迁移')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  const hadDatabase = await access(join(target, 'library.sqlite')).then(
    () => true,
    () => false,
  )
  const store = new Store(target),
    files = new Files(target)
  await files.init()
  const namespace = 'dsh-migration:' + digest(sourceHome).slice(0, 16)
  try {
    if (hadDatabase) {
      const backupDir = join(target, 'migration-backups')
      await mkdir(backupDir, { recursive: true, mode: 0o700 })
      const backupPath = join(backupDir, `library-${Date.now()}-${randomBytes(4).toString('hex')}.sqlite`)
      await backup(store.db, backupPath)
      await chmod(backupPath, 0o600)
    }
    const folderMap = new Map<string, string>()
    function migrateFolder(oldId: string, seen = new Set<string>()): string {
      if (folderMap.has(oldId)) return folderMap.get(oldId)!
      if (seen.has(oldId)) throw new Error('源分类有循环引用')
      seen.add(oldId)
      const old = folders.find((f) => f.id === oldId)
      if (!old) throw new Error('源文献分类不存在')
      const parent = old.parentId ? migrateFolder(old.parentId, seen) : null
      const existing = store.folders().find((f) => f.parent_id === parent && f.name === old.name)
      const id = existing?.id ?? store.createFolder(old.name, parent, 'migration:dsh').id
      folderMap.set(oldId, id)
      return id
    }
    folders.forEach((f) => migrateFolder(f.id))
    const documentMap = new Map<string, string>()
    for (const [index, item] of descriptors.entries()) {
      const { source, revision, assets } = item
      const originalHash = revision.originalBlob.slice(7)
      await copyVerified(
        blobPath(sourceBlobs, revision.originalBlob),
        files.original(originalHash),
        originalHash,
      )
      for (const asset of assets)
        await copyVerified(
          blobPath(sourceBlobs, asset),
          join(target, 'assets', asset.slice(7)),
          asset.slice(7),
        )
      const oldLocation = sourceFolder.get(source.id)
      const added = store.addDocument({
        filename: source.originalFileName || revision.fileName || `${source.title}.${source.format}`,
        format: source.format ?? revision.format,
        hash: originalHash,
        folderId: oldLocation ? migrateFolder(oldLocation) : null,
        setIds: [],
      })
      const docId = added.document.id
      documentMap.set(source.id, docId)
      if (!added.duplicate || added.document.state !== 'ready') {
        const blocks = (await readFile(blobPath(sourceBlobs, revision.blocksBlob), 'utf8'))
          .split('\n')
          .filter(Boolean)
          .map((line) => JSON.parse(line))
        const value: NormalizedDocument = {
          blocks,
          markdown: await readFile(blobPath(sourceBlobs, revision.markdownBlob), 'utf8'),
          outline: revision.outline,
          sha256: revision.sha256,
          pageCount: revision.pageCount,
          assets: new Map(),
        }
        store.publish(docId, value, {
          title: source.displayTitle || source.title,
          authors: source.authors ?? [],
        })
        store.run('UPDATE documents SET created_at=? WHERE id=?', source.createdAt, docId)
        for (const job of store.jobs().filter((j) => j.documentId === docId)) {
          job.state = 'ready'
          job.stage = '已迁移 DSH 解析结果（未重新解析）'
          store.saveJob(job)
        }
        report.imported++
      } else report.reused++
      store.setSetting(namespace + ':document:' + source.id, { documentId: docId, revisionId: revision.id })
      options.progress?.(`文献 ${index + 1}/${descriptors.length} 已校验并迁移`)
    }
    for (const set of readingSets) {
      const setting = namespace + ':set:' + set.identity
      const previous = store.setting<string | null>(setting, null)
      if (previous && store.sets().some((s) => s.id === previous)) continue
      const saved = store.saveSet(
        null,
        set.name,
        set.sourceIds.map((id) => documentMap.get(id)!),
      )
      store.setSetting(setting, saved.id)
    }
    store.setSetting(namespace + ':report', { ...report, completedAt: Date.now() })
    store.audit('migration:dsh', 'import_library', null, null, report)
    await mkdir(join(target, 'migration-reports'), { recursive: true, mode: 0o700 })
    await writeFile(
      join(target, 'migration-reports', report.sourceSnapshotHash + '.json'),
      JSON.stringify(report, null, 2),
      { mode: 0o600 },
    )
    return report
  } finally {
    store.close()
  }
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  const args = process.argv.slice(2)
  const option = (name: string, fallback: string) =>
    args.includes(name) ? args[args.indexOf(name) + 1] : fallback
  const result = await migrateDsh({
    dshHome: option('--dsh-home', join(homedir(), '.dsh')),
    dataDir: option('--data-dir', join(homedir(), '.local/share/literature-reader')),
    dryRun: args.includes('--dry-run'),
    progress: (message) => console.log(message),
  })
  console.log(JSON.stringify(result, null, 2))
}
