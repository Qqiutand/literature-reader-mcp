import { randomBytes } from 'node:crypto'
import { z } from 'zod'
import { AppError, now, ref } from './types.ts'
import type { Store } from './store.ts'

export const folderCleanupSchema = z
  .object({
    operations: z
      .array(z.object({ kind: z.literal('delete_empty_folder'), folderRef: ref }).strict())
      .min(1)
      .max(1000),
    reason: z.string().max(2000).default(''),
  })
  .strict()

export interface FolderCleanupProposal extends z.infer<typeof folderCleanupSchema> {
  category: 'folder_cleanup'
  id: string
  keyId: string
  keyName: string
  status: string
  lines: string[]
  taxonomy: number
  createdAt: number
  expiresAt: number
  results?: string[]
  archivedAt?: number
}

// Retained/legacy memberships also block deletion. No document metadata is exposed.
const membershipQuery = `SELECT folder_id,document_id FROM document_folders
  UNION SELECT folder_id,id AS document_id FROM documents WHERE folder_id IS NOT NULL`

export function libraryFolders(store: Store, keyId: string) {
  store.permit(keyId, 'manage_library_folders')
  const folders = store.folders(),
    byId = new Map(folders.map((f) => [f.id, f])),
    direct = new Map<string, Set<string>>(),
    subtree = new Map<string, Set<string>>(),
    children = new Map<string, number>()
  for (const f of folders) {
    direct.set(f.id, new Set())
    subtree.set(f.id, new Set())
    if (f.parent_id) children.set(f.parent_id, (children.get(f.parent_id) ?? 0) + 1)
  }
  for (const link of store.all<{ folder_id: string; document_id: string }>(membershipQuery)) {
    direct.get(link.folder_id)?.add(link.document_id)
    const visited = new Set<string>()
    let current: string | null = link.folder_id
    while (current && !visited.has(current)) {
      visited.add(current)
      subtree.get(current)?.add(link.document_id)
      current = byId.get(current)?.parent_id ?? null
    }
  }
  return folders.map((f) => ({
    folderRef: f.id,
    parentRef: f.parent_id,
    name: f.name,
    path: store.folderPath(f.id),
    version: f.version,
    directDocumentCount: direct.get(f.id)!.size,
    documentCount: subtree.get(f.id)!.size,
    childFolderCount: children.get(f.id) ?? 0,
    canDeleteEmpty: subtree.get(f.id)!.size === 0 && !children.has(f.id),
  }))
}

function validateCleanup(store: Store, operations: FolderCleanupProposal['operations']) {
  const removed = new Set<string>()
  return operations.map((op) => {
    if (removed.has(op.folderRef)) throw new AppError('INVALID_PLAN', '同一分类不能重复删除')
    const folder = store.folder(op.folderRef)
    if (
      store.get(
        `SELECT 1 FROM document_folders WHERE folder_id=?
      UNION ALL SELECT 1 FROM documents WHERE folder_id=? LIMIT 1`,
        folder.id,
        folder.id,
      )
    )
      throw new AppError(
        'FOLDER_NOT_EMPTY',
        `分类「${store.folderPath(folder.id)}」仍有关联文献（含保留记录），不能删除`,
        409,
      )
    if (
      store
        .all<{ id: string }>('SELECT id FROM folders WHERE parent_id=?', folder.id)
        .some((f) => !removed.has(f.id))
    )
      throw new AppError(
        'FOLDER_NOT_EMPTY',
        `分类「${store.folderPath(folder.id)}」仍有子分类。须逐项列出空子分类，并按子到父的顺序提交；不会自动递归删除`,
        409,
      )
    removed.add(folder.id)
    return { folder, path: store.folderPath(folder.id) }
  })
}

export function proposeFolderCleanup(store: Store, keyId: string, input: unknown): FolderCleanupProposal {
  return store.transaction(() => {
    const key = store.permit(keyId, 'manage_library_folders'),
      plan = folderCleanupSchema.parse(input),
      targets = validateCleanup(store, plan.operations)
    const proposal: FolderCleanupProposal = {
      ...plan,
      category: 'folder_cleanup',
      id: 'plan_' + randomBytes(12).toString('base64url'),
      keyId,
      keyName: key.name,
      status: 'pending',
      lines: targets.map(
        ({ path }) =>
          `删除空分类「${path}」。执行时须无关联文献且无剩余子分类；不删除文献、附件或书单，不修改密钥授权。`,
      ),
      taxonomy: store.setting('taxonomy', 0),
      createdAt: now(),
      expiresAt: now() + 86400000,
    }
    store.run('INSERT INTO proposals VALUES (?,?)', proposal.id, JSON.stringify(proposal))
    return proposal
  })
}

// Only inside Store.decide's transaction after browser approval. Revalidate the
// entire batch before deleting anything; never use promote_contents semantics.
export function executeFolderCleanup(store: Store, proposal: FolderCleanupProposal) {
  store.permit(proposal.keyId, 'manage_library_folders')
  if (proposal.taxonomy !== store.setting('taxonomy', 0))
    throw new AppError('VERSION_CONFLICT', '分类结构已变化，请重新生成清理方案', 409)
  const plan = folderCleanupSchema.parse({ operations: proposal.operations, reason: proposal.reason }),
    targets = validateCleanup(store, plan.operations)
  for (const { folder, path } of targets) {
    store.run('DELETE FROM folders WHERE id=?', folder.id)
    store.audit(proposal.keyId, 'delete_empty_folder', null, { folder, path }, null)
  }
  store.bumpTaxonomy()
}
