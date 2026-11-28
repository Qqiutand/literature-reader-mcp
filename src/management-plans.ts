import { z } from 'zod'
import { createHash, randomBytes } from 'node:crypto'
import { writeFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { AppError, label, ref, now } from './types.ts'
import { tokenizeForFts, type Store } from './store.ts'

const refs = z.array(ref).max(500)
const attachmentName = z
  .string()
  .trim()
  .min(1)
  .max(300)
  .refine((s) => !/[\x00-\x1f\x7f/\\]/.test(s), '附件名称不能包含路径或控制字符')
export const setOperation = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('create_set'),
      name: label,
      folderRef: ref.nullable().default(null),
      documentRefs: refs,
    })
    .strict(),
  z.object({ kind: z.literal('rename_set'), setRef: ref, name: label }).strict(),
  z
    .object({
      kind: z.literal('change_set_members'),
      setRef: ref,
      addDocumentRefs: refs.default([]),
      removeDocumentRefs: refs.default([]),
    })
    .strict(),
  z.object({ kind: z.literal('move_set'), setRef: ref, folderRef: ref.nullable() }).strict(),
  z.object({ kind: z.literal('delete_set'), setRef: ref }).strict(),
])
export const attachmentOperation = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('rename_attachment'),
      documentRef: ref,
      attachmentRef: ref,
      name: attachmentName,
    })
    .strict(),
  z.object({ kind: z.literal('detach_attachment'), documentRef: ref, attachmentRef: ref }).strict(),
  z.object({ kind: z.literal('attach_document'), documentRef: ref, sourceDocumentRef: ref }).strict(),
  z
    .object({
      kind: z.literal('add_note'),
      documentRef: ref,
      name: attachmentName.refine((s) => s.toLowerCase().endsWith('.md'), '新笔记名称需以 .md 结尾'),
      text: z.string().min(1).max(12000),
    })
    .strict(),
  z
    .object({
      kind: z.literal('replace_note'),
      documentRef: ref,
      attachmentRef: ref,
      text: z.string().min(1).max(12000),
    })
    .strict(),
])
export const setPlanSchema = z
  .object({ operations: z.array(setOperation).min(1).max(100), reason: z.string().max(2000).default('') })
  .strict()
export const attachmentPlanSchema = z
  .object({
    operations: z.array(attachmentOperation).min(1).max(50),
    reason: z.string().max(2000).default(''),
  })
  .strict()
type ManagementOperation = z.infer<typeof setOperation> | z.infer<typeof attachmentOperation>
export type ManagementCategory = 'sets' | 'attachments'
export interface ManagementProposal {
  id: string
  category: ManagementCategory
  keyId: string
  keyName: string
  status: string
  reason: string
  operations: ManagementOperation[]
  lines: string[]
  snapshot: string
  createdAt: number
  expiresAt: number
  results?: string[]
  archivedAt?: number
}
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const newId = (kind: string) => kind + '_' + randomBytes(12).toString('base64url')
const noteText = (text: string) => '> AI 生成笔记，经用户确认；不是文献原文。\n\n' + text

export function managedSetFolders(store: Store, keyId: string) {
  store.permit(keyId, 'manage_sets')
  const known = new Set<string>()
  const key = store.key(keyId)
  if (key.allBooks)
    return store.setFolders().map((f) => ({ folderRef: f.id, name: f.name, path: store.setFolderPath(f.id) }))
  for (const g of key.folderGrants) {
    known.add(g.folderId)
    if (g.recursive)
      for (const f of store.setFolders()) {
        let current: string | null = f.id
        while (current) {
          if (current === g.folderId) {
            known.add(f.id)
            break
          }
          current = store.setFolder(current).parent_id
        }
      }
  }
  for (const s of store.authorizedSets(keyId)) if (s.folder_id) known.add(s.folder_id)
  return store
    .setFolders()
    .filter((f) => known.has(f.id))
    .map((f) => ({ folderRef: f.id, name: f.name, path: store.setFolderPath(f.id) }))
}

function prepare(
  store: Store,
  keyId: string,
  category: ManagementCategory,
  operations: ManagementOperation[],
) {
  store.permit(keyId, category === 'sets' ? 'manage_sets' : 'manage_attachments')
  const state: unknown[] = [],
    lines: string[] = []
  const key = store.key(keyId)
  state.push({
    setIds: key.setIds,
    folderGrants: key.folderGrants,
    effectiveSetIds: key.effectiveSetIds,
    ...(key.allBooks ? { allBooks: true } : {}),
  })
  const touched = new Set<string>()
  const touch = (key: string) => {
    if (touched.has(key))
      throw new AppError('INVALID_PLAN', '同一方案中每份书单或附件只能修改一次，请合并或拆分方案')
    touched.add(key)
  }
  const doc = (id: string) => {
    const d = store.authorizeDocument(keyId, id)
    state.push({ id: d.id, title: d.title, version: d.version })
    return d
  }
  const targetFolder = (id: string | null) => {
    if (id === null)
      return key.allBooks
        ? '未分类（已在全部书籍授权范围内）'
        : '未分类（需用户单独授权后，AI 才能访问新书单）'
    const f = managedSetFolders(store, keyId).find((f) => f.folderRef === id)
    if (!f) throw new AppError('FORBIDDEN', '目标书单文件夹不在此密钥的管理范围', 403)
    state.push(f)
    return f.path
  }
  for (const op of operations) {
    if (op.kind === 'create_set') {
      const target = targetFolder(op.folderRef),
        documents = [...new Set(op.documentRefs)].map(doc)
      lines.push(
        `创建书单「${op.name}」，位置「${target}」，加入文献：${documents.map((d) => '《' + d.title + '》').join('、') || '无（空书单）'}。不新增密钥授权；现有全部书籍或目录授权按范围生效。`,
      )
      continue
    }
    if ('setRef' in op) {
      touch('set:' + op.setRef)
      const set = store.resolveSet(keyId, op.setRef)
      state.push(set)
      if (op.kind === 'rename_set')
        lines.push(`将书单「${set.name}」改名为「${op.name}」。对使用此书单的所有密钥生效。`)
      if (op.kind === 'delete_set')
        lines.push(
          `删除书单「${set.name}」及其授权关联（${set.documentIds.length} 篇文献）；保留全部原文件和附件。`,
        )
      if (op.kind === 'move_set')
        lines.push(
          `将书单「${set.name}」从「${store.setFolderPath(set.folder_id)}」移动到「${targetFolder(op.folderRef)}」。目录授权范围将按新位置重新计算。`,
        )
      if (op.kind === 'change_set_members') {
        const adding = [...new Set(op.addDocumentRefs)].map(doc),
          removing = [...new Set(op.removeDocumentRefs)].map(doc)
        if (!adding.length && !removing.length) throw new AppError('INVALID_PLAN', '书单成员变更不能为空')
        if (adding.some((d) => op.removeDocumentRefs.includes(d.id)))
          throw new AppError('INVALID_PLAN', '同一文献不能同时添加和移除')
        if (removing.some((d) => !set.documentIds.includes(d.id)))
          throw new AppError('INVALID_PLAN', '待移除文献不在目标书单内')
        lines.push(
          `修改书单「${set.name}」：添加 ${adding.map((d) => '《' + d.title + '》').join('、') || '无'}；移除 ${removing.map((d) => '《' + d.title + '》').join('、') || '无'}。所有使用该书单的密钥同步变化；不删除原文件。`,
        )
      }
      continue
    }
    if (!('documentRef' in op)) throw new AppError('INVALID_PLAN', '操作类型不匹配')
    const parent = doc(op.documentRef)
    if ('attachmentRef' in op) {
      touch('attachment:' + op.attachmentRef)
      const a = store.attachment(parent.id, op.attachmentRef)
      state.push(a)
      if (op.kind === 'rename_attachment')
        lines.push(`将《${parent.title}》的附件「${a.name}」改名为「${op.name}」，不更改文件格式。`)
      if (op.kind === 'detach_attachment')
        lines.push(`从《${parent.title}》移除附件「${a.name}」的关联，其他文献不受影响；保留磁盘原文件。`)
      if (op.kind === 'replace_note') {
        if (!a.media_type.startsWith('text/'))
          throw new AppError('INVALID_PLAN', '只能更新文本笔记，不能改写 PDF、EPUB 或图片')
        lines.push(
          `替换《${parent.title}》的笔记「${a.name}」全文，标记为 AI 生成。旧内容保留在修改记录中。新内容如下：\n${noteText(op.text)}`,
        )
      }
    } else if (op.kind === 'attach_document') {
      if (parent.id === op.sourceDocumentRef) throw new AppError('INVALID_PLAN', '不能把文献附加到自身')
      const source = doc(op.sourceDocumentRef)
      state.push(store.attachments(parent.id))
      lines.push(
        `将已授权文献《${source.title}》作为《${parent.title}》的附件。复用原文件和解析结果，不重复解析；父文献的所有阅读者也可读取此附件。`,
      )
    } else if (op.kind === 'add_note') {
      state.push(store.attachments(parent.id))
      lines.push(
        `为《${parent.title}》新增 Markdown 笔记「${op.name}」，标记为 AI 生成，跟随父文献授权。完整内容：\n${noteText(op.text)}`,
      )
    }
  }
  return { lines, snapshot: digest(state) }
}

export function proposeManagement(
  store: Store,
  keyId: string,
  category: ManagementCategory,
  input: unknown,
): ManagementProposal {
  const a = (category === 'sets' ? setPlanSchema : attachmentPlanSchema).parse(input)
  if (JSON.stringify(a).length > 180000) throw new AppError('INVALID_PLAN', '方案过长，请分批提交')
  const prepared = prepare(store, keyId, category, a.operations)
  if (JSON.stringify(prepared.lines).length > 180000)
    throw new AppError('INVALID_PLAN', '完整确认清单过长，请分批提交')
  const p: ManagementProposal = {
    id: newId('plan'),
    category,
    keyId,
    keyName: store.key(keyId).name,
    status: 'pending',
    reason: a.reason,
    operations: a.operations,
    ...prepared,
    createdAt: now(),
    expiresAt: now() + 86400000,
  }
  store.run('INSERT INTO proposals VALUES (?,?)', p.id, JSON.stringify(p))
  return p
}

/** Called only inside the browser decision transaction, never from an MCP execute endpoint. */
export function executeManagement(store: Store, p: ManagementProposal) {
  const current = prepare(store, p.keyId, p.category, p.operations)
  if (current.snapshot !== p.snapshot)
    throw new AppError('VERSION_CONFLICT', '书单、附件或授权已变化，请重新生成方案', 409)
  for (const op of p.operations) {
    if (op.kind === 'create_set') {
      const ref = newId('set')
      store.run('INSERT INTO sets(id,name,folder_id) VALUES (?,?,?)', ref, op.name, op.folderRef)
      for (const d of new Set(op.documentRefs)) store.run('INSERT INTO set_documents VALUES (?,?)', ref, d)
    } else if (op.kind === 'rename_set')
      store.run('UPDATE sets SET name=?,version=version+1 WHERE id=?', op.name, op.setRef)
    else if (op.kind === 'move_set')
      store.run('UPDATE sets SET folder_id=?,version=version+1 WHERE id=?', op.folderRef, op.setRef)
    else if (op.kind === 'delete_set') store.run('DELETE FROM sets WHERE id=?', op.setRef)
    else if (op.kind === 'change_set_members') {
      for (const d of op.addDocumentRefs)
        store.run('INSERT OR IGNORE INTO set_documents VALUES (?,?)', op.setRef, d)
      for (const d of op.removeDocumentRefs)
        store.run('DELETE FROM set_documents WHERE set_id=? AND document_id=?', op.setRef, d)
      store.run('UPDATE sets SET version=version+1 WHERE id=?', op.setRef)
    } else if (op.kind === 'rename_attachment')
      store.run('UPDATE attachments SET name=? WHERE id=?', op.name, op.attachmentRef)
    else if (op.kind === 'detach_attachment') {
      store.run('DELETE FROM attachments_fts WHERE attachment_id=?', op.attachmentRef)
      store.run('DELETE FROM attachments WHERE id=?', op.attachmentRef)
    } else if (op.kind === 'attach_document') {
      const d = store.document(op.sourceDocumentRef)
      const filePath = join(store.root, 'originals', d.hash)
      const ref = newId('attachment')
      store.run(
        'INSERT OR IGNORE INTO attachments(id,document_id,name,media_type,hash,size,created_at,text_content,parsed_document_id) VALUES (?,?,?,?,?,?,?,NULL,?)',
        ref,
        op.documentRef,
        d.filename,
        d.format === 'pdf' ? 'application/pdf' : 'application/epub+zip',
        d.hash,
        statSync(filePath).size,
        now(),
        d.id,
      )
    } else if (op.kind === 'add_note' || op.kind === 'replace_note') {
      const text = noteText(op.text),
        bytes = Buffer.from(text),
        hash = createHash('sha256').update(bytes).digest('hex')
      try {
        writeFileSync(join(store.root, 'attachments', hash), bytes, { flag: 'wx', mode: 0o600 })
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
      }
      if (op.kind === 'add_note') {
        const ref = newId('attachment')
        if (!store.get('SELECT id FROM attachments WHERE document_id=? AND hash=?', op.documentRef, hash)) {
          store.run(
            'INSERT INTO attachments(id,document_id,name,media_type,hash,size,created_at,text_content,parsed_document_id) VALUES (?,?,?,?,?,?,?,?,NULL)',
            ref,
            op.documentRef,
            op.name,
            'text/markdown',
            hash,
            bytes.length,
            now(),
            text,
          )
          store.run('INSERT INTO attachments_fts VALUES (?,?,?)', ref, op.documentRef, tokenizeForFts(text))
        }
      } else {
        const before = store.attachment(op.documentRef, op.attachmentRef)
        store.audit('browser', 'replace_note', op.documentRef, before, { planId: p.id, hash })
        store.run(
          'UPDATE attachments SET hash=?,size=?,text_content=? WHERE id=?',
          hash,
          bytes.length,
          text,
          op.attachmentRef,
        )
        store.run('DELETE FROM attachments_fts WHERE attachment_id=?', op.attachmentRef)
        store.run(
          'INSERT INTO attachments_fts VALUES (?,?,?)',
          op.attachmentRef,
          op.documentRef,
          tokenizeForFts(text),
        )
      }
    }
  }
}
