import { DatabaseSync } from 'node:sqlite'
import { mkdirSync, chmodSync } from 'node:fs'
import { join } from 'node:path'
import { createHash, randomBytes } from 'node:crypto'
import {
  AppError,
  ALL_BOOKS_REF,
  now,
  type Document,
  type Folder,
  type Key,
  type Permission,
  type Operation,
  type Summary,
  type Job,
  type MineruSettings,
  type Attachment,
  type SetFolderGrant,
} from './types.ts'
import type { NormalizedDocument } from './vendor/dsh/extraction/canonicalizer.ts'
import type { StudyBlock, OutlineItem } from './vendor/dsh/study/types.ts'
import { executeManagement, type ManagementProposal } from './management-plans.ts'
import { executeFolderCleanup, type FolderCleanupProposal } from './folder-cleanup.ts'

export const id = (prefix: string) => `${prefix}_${randomBytes(12).toString('base64url')}`
const hash = (s: string) => createHash('sha256').update(s).digest('hex')
const ftsSegmenter = new Intl.Segmenter('zh', { granularity: 'word' })
const CJK_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u
const FTS_SCHEMA_VERSION = 2

/** Pre-tokenize text for SQLite FTS5 unicode61 so CJK words and substrings are searchable. */
export function tokenizeForFts(input: string): string {
  if (!input) return ''
  const tokens: string[] = []
  for (const seg of ftsSegmenter.segment(input)) {
    if (!seg.isWordLike) continue
    const w = seg.segment
    tokens.push(w)
    if (CJK_RE.test(w)) {
      const chars = [...w]
      if (chars.length >= 2) {
        for (let i = 0; i < chars.length - 1; i += 1) {
          const bigram = chars[i]! + chars[i + 1]!
          if (bigram !== w) tokens.push(bigram)
        }
      }
    }
  }
  return tokens.join(' ')
}

/** Extract a bounded snippet centered around the first matched query term. */
export function centeredSnippet(
  rawText: string,
  terms: readonly string[],
  maxLen = 1000,
): { text: string; truncated: boolean } {
  if (rawText.length <= maxLen) return { text: rawText, truncated: false }
  const lower = rawText.toLowerCase()
  let hitIndex = -1
  for (const term of terms) {
    if (!term) continue
    const idx = lower.indexOf(term.toLowerCase())
    if (idx >= 0 && (hitIndex < 0 || idx < hitIndex)) hitIndex = idx
  }
  if (hitIndex < 0 || hitIndex < maxLen - 120) {
    return { text: rawText.slice(0, maxLen), truncated: true }
  }
  let start = Math.max(0, hitIndex - Math.floor(maxLen * 0.35))
  start = Math.min(start, rawText.length - maxLen)
  const end = Math.min(rawText.length, start + maxLen)
  return {
    text: (start > 0 ? '…' : '') + rawText.slice(start, end),
    truncated: true,
  }
}
export const defaultMineru: MineruSettings = {
  baseUrl: 'https://mineru.net',
  token: '',
  model: 'vlm',
  language: 'ch',
  ocr: false,
  tables: true,
  formulas: true,
  pagesPerTask: 180,
  paused: false,
}
export interface OrganizationProposal {
  category?: 'organization'
  id: string
  keyId: string
  keyName: string
  status: string
  reason: string
  operations: Operation[]
  lines: string[]
  versions: Record<string, number>
  taxonomy: number
  createdAt: number
  expiresAt: number
  results?: string[]
  archivedAt?: number
}
export type Proposal = OrganizationProposal | ManagementProposal | FolderCleanupProposal
function isManagementProposal(p: Proposal): p is ManagementProposal {
  return p.category === 'sets' || p.category === 'attachments'
}

export class Store {
  db: DatabaseSync
  constructor(readonly root: string) {
    mkdirSync(root, { recursive: true, mode: 0o700 })
    chmodSync(root, 0o700)
    this.db = new DatabaseSync(join(root, 'library.sqlite'))
    chmodSync(join(root, 'library.sqlite'), 0o600)
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS settings (name TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS folders (id TEXT PRIMARY KEY,name TEXT NOT NULL,parent_id TEXT REFERENCES folders(id),version INTEGER NOT NULL DEFAULT 1,created_by TEXT);
      CREATE UNIQUE INDEX IF NOT EXISTS folder_name ON folders(coalesce(parent_id,''),name);
      CREATE TABLE IF NOT EXISTS documents (id TEXT PRIMARY KEY,title TEXT NOT NULL,filename TEXT NOT NULL,format TEXT NOT NULL,hash TEXT NOT NULL UNIQUE,folder_id TEXT REFERENCES folders(id),state TEXT NOT NULL,version INTEGER NOT NULL DEFAULT 1,created_at INTEGER NOT NULL,authors TEXT NOT NULL DEFAULT '',page_count INTEGER,content_hash TEXT,summary_json TEXT);
      CREATE TABLE IF NOT EXISTS document_folders (document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,folder_id TEXT NOT NULL REFERENCES folders(id) ON DELETE CASCADE,PRIMARY KEY(document_id,folder_id));
      CREATE INDEX IF NOT EXISTS document_folders_by_folder ON document_folders(folder_id,document_id);
      CREATE TABLE IF NOT EXISTS sets (id TEXT PRIMARY KEY,name TEXT NOT NULL,version INTEGER NOT NULL DEFAULT 1);
      CREATE TABLE IF NOT EXISTS set_documents (set_id TEXT NOT NULL REFERENCES sets(id) ON DELETE CASCADE,document_id TEXT NOT NULL REFERENCES documents(id),PRIMARY KEY(set_id,document_id));
      CREATE TABLE IF NOT EXISTS keys (id TEXT PRIMARY KEY,name TEXT NOT NULL,token_hash TEXT NOT NULL UNIQUE,token_secret TEXT NOT NULL,permissions TEXT NOT NULL,revoked INTEGER NOT NULL DEFAULT 0,created_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS key_sets (key_id TEXT NOT NULL REFERENCES keys(id),set_id TEXT NOT NULL REFERENCES sets(id) ON DELETE CASCADE,PRIMARY KEY(key_id,set_id));
      CREATE TABLE IF NOT EXISTS jobs (id TEXT PRIMARY KEY,data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS content (document_id TEXT PRIMARY KEY REFERENCES documents(id),outline TEXT NOT NULL,markdown TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS chunks (document_id TEXT NOT NULL REFERENCES documents(id),ordinal INTEGER NOT NULL,data TEXT NOT NULL,PRIMARY KEY(document_id,ordinal));
      CREATE VIRTUAL TABLE IF NOT EXISTS chunks_fts USING fts5(document_id UNINDEXED,ordinal UNINDEXED,heading_text,text);
      CREATE TABLE IF NOT EXISTS proposals (id TEXT PRIMARY KEY,data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS audit (id INTEGER PRIMARY KEY,time INTEGER NOT NULL,actor TEXT NOT NULL,action TEXT NOT NULL,document_id TEXT,before_json TEXT,after_json TEXT);
      CREATE TABLE IF NOT EXISTS attachments (id TEXT PRIMARY KEY, document_id TEXT NOT NULL REFERENCES documents(id),name TEXT NOT NULL,media_type TEXT NOT NULL,hash TEXT NOT NULL,size INTEGER NOT NULL,created_at INTEGER NOT NULL,text_content TEXT,UNIQUE(document_id,hash));
      CREATE TABLE IF NOT EXISTS set_folders (id TEXT PRIMARY KEY,name TEXT NOT NULL,parent_id TEXT REFERENCES set_folders(id));
      CREATE UNIQUE INDEX IF NOT EXISTS set_folder_name ON set_folders(coalesce(parent_id,''),name);
      CREATE TABLE IF NOT EXISTS key_set_folders (key_id TEXT NOT NULL REFERENCES keys(id),folder_id TEXT NOT NULL REFERENCES set_folders(id),recursive INTEGER NOT NULL,PRIMARY KEY(key_id,folder_id));
      CREATE VIRTUAL TABLE IF NOT EXISTS attachments_fts USING fts5(attachment_id UNINDEXED,document_id UNINDEXED,text);
      PRAGMA user_version=2;`)
    if (!this.all<{ name: string }>('PRAGMA table_info(documents)').some((c) => c.name === 'in_library'))
      this.db.exec('ALTER TABLE documents ADD COLUMN in_library INTEGER NOT NULL DEFAULT 1')
    if (
      !this.all<{ name: string }>('PRAGMA table_info(attachments)').some(
        (c) => c.name === 'parsed_document_id',
      )
    )
      this.db.exec('ALTER TABLE attachments ADD COLUMN parsed_document_id TEXT REFERENCES documents(id)')
    if (!this.all<{ name: string }>('PRAGMA table_info(sets)').some((c) => c.name === 'folder_id'))
      this.db.exec('ALTER TABLE sets ADD COLUMN folder_id TEXT REFERENCES set_folders(id)')
    if (!this.all<{ name: string }>('PRAGMA table_info(keys)').some((c) => c.name === 'all_books'))
      this.db.exec(
        'ALTER TABLE keys ADD COLUMN all_books INTEGER NOT NULL DEFAULT 0 CHECK(all_books IN (0,1))',
      )
    // Import the old single-folder location once, never on every restart: doing so
    // would resurrect a membership the user has deliberately removed.
    this.transaction(() => {
      if (!this.setting('document-folders-migrated', false)) {
        this.run(
          'INSERT OR IGNORE INTO document_folders SELECT id,folder_id FROM documents WHERE folder_id IS NOT NULL',
        )
        this.setSetting('document-folders-migrated', true)
      }
    })
    if (!this.setting('attachments-fts-initialized', false)) {
      this.transaction(() => {
        const ins = this.db.prepare('INSERT INTO attachments_fts VALUES (?,?,?)')
        for (const row of this.all<{ id: string; document_id: string; text_content: string }>(
          'SELECT id,document_id,text_content FROM attachments WHERE text_content IS NOT NULL',
        )) {
          ins.run(row.id, row.document_id, tokenizeForFts(row.text_content))
        }
        this.setSetting('attachments-fts-initialized', true)
      })
    }
    this.migrateFtsIndex()
  }
  private migrateFtsIndex() {
    if (this.setting('fts-schema-version', 1) >= FTS_SCHEMA_VERSION) return
    this.transaction(() => {
      this.db.exec(
        'DROP TABLE IF EXISTS chunks_fts; CREATE VIRTUAL TABLE chunks_fts USING fts5(document_id UNINDEXED,ordinal UNINDEXED,heading_text,text);',
      )
      const insertChunk = this.db.prepare('INSERT INTO chunks_fts VALUES (?,?,?,?)')
      for (const row of this.all<{ document_id: string; ordinal: number; data: string }>(
        'SELECT document_id,ordinal,data FROM chunks',
      )) {
        const b = JSON.parse(row.data) as StudyBlock
        const headingText = tokenizeForFts((b.headingPath ?? []).join(' '))
        insertChunk.run(row.document_id, row.ordinal, headingText, tokenizeForFts(b.text ?? ''))
      }
      this.run('DELETE FROM attachments_fts')
      const insertAtt = this.db.prepare('INSERT INTO attachments_fts VALUES (?,?,?)')
      for (const row of this.all<{ id: string; document_id: string; text_content: string }>(
        'SELECT id,document_id,text_content FROM attachments WHERE text_content IS NOT NULL',
      )) {
        insertAtt.run(row.id, row.document_id, tokenizeForFts(row.text_content))
      }
      this.setSetting('fts-schema-version', FTS_SCHEMA_VERSION)
    })
  }
  close() {
    this.db.close()
  }
  get<T>(sql: string, ...args: any[]): T | undefined {
    return this.db.prepare(sql).get(...args) as T | undefined
  }
  all<T>(sql: string, ...args: any[]): T[] {
    return this.db.prepare(sql).all(...args) as T[]
  }
  run(sql: string, ...args: any[]) {
    return this.db.prepare(sql).run(...args)
  }
  transaction<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const r = fn()
      this.db.exec('COMMIT')
      return r
    } catch (e) {
      this.db.exec('ROLLBACK')
      throw e
    }
  }
  setting<T>(name: string, fallback: T): T {
    const row = this.get<{ value: string }>('SELECT value FROM settings WHERE name=?', name)
    return row ? JSON.parse(row.value) : fallback
  }
  setSetting(name: string, value: unknown) {
    this.run(
      'INSERT INTO settings VALUES (?,?) ON CONFLICT(name) DO UPDATE SET value=excluded.value',
      name,
      JSON.stringify(value),
    )
  }
  bumpTaxonomy() {
    this.setSetting('taxonomy', this.setting('taxonomy', 0) + 1)
  }
  audit(actor: string, action: string, documentId: string | null, before: unknown, after: unknown) {
    this.run(
      'INSERT INTO audit(time,actor,action,document_id,before_json,after_json) VALUES (?,?,?,?,?,?)',
      now(),
      actor,
      action,
      documentId,
      JSON.stringify(before),
      JSON.stringify(after),
    )
  }
  document(docId: string): Document {
    const row = this.get<any>('SELECT * FROM documents WHERE id=?', docId)
    if (!row) throw new AppError('NOT_FOUND', '文献不存在', 404)
    const { summary_json, ...doc } = row
    const folder_ids = this.all<{ folder_id: string }>(
      'SELECT folder_id FROM document_folders WHERE document_id=? ORDER BY folder_id',
      docId,
    ).map((r) => r.folder_id)
    return { ...doc, folder_ids, summary: summary_json ? JSON.parse(summary_json) : null }
  }
  listDocuments() {
    return this.libraryDocumentIds().map((docId) => this.document(docId))
  }
  libraryDocumentIds() {
    return this.all<{ id: string }>(
      'SELECT id FROM documents WHERE in_library=1 ORDER BY created_at DESC,id',
    ).map((r) => r.id)
  }
  attachments(docId: string) {
    this.document(docId)
    return this.all<Omit<Attachment, 'text_content'>>(
      'SELECT id,document_id,name,media_type,hash,size,created_at,parsed_document_id FROM attachments WHERE document_id=? ORDER BY created_at DESC,id',
      docId,
    ).map((a) => ({
      ...a,
      state: a.parsed_document_id ? this.document(a.parsed_document_id).state : 'ready',
    }))
  }
  attachment(docId: string, attachmentId: string) {
    this.document(docId)
    const row = this.get<Attachment>(
      'SELECT * FROM attachments WHERE document_id=? AND id=?',
      docId,
      attachmentId,
    )
    if (!row) throw new AppError('NOT_FOUND', '此文献没有这个附件', 404)
    return row
  }
  addAttachment(
    docId: string,
    data: {
      name: string
      mediaType: string
      hash: string
      size: number
      text: string | null
      parsedDocumentId?: string
    },
  ) {
    return this.transaction(() => {
      this.document(docId)
      const existing = this.get<Attachment>(
        'SELECT * FROM attachments WHERE document_id=? AND hash=?',
        docId,
        data.hash,
      )
      if (existing) return { attachment: existing, duplicate: true }
      const attachmentId = id('attachment')
      this.run(
        'INSERT INTO attachments VALUES (?,?,?,?,?,?,?,?,?)',
        attachmentId,
        docId,
        data.name,
        data.mediaType,
        data.hash,
        data.size,
        now(),
        data.text,
        data.parsedDocumentId ?? null,
      )
      if (data.text !== null)
        this.run('INSERT INTO attachments_fts VALUES (?,?,?)', attachmentId, docId, tokenizeForFts(data.text))
      this.audit('browser', 'attach_file', docId, null, { attachmentId, name: data.name, size: data.size })
      return { attachment: this.attachment(docId, attachmentId), duplicate: false }
    })
  }
  readAttachment(
    docId: string,
    attachmentId: string,
    offset: number,
    maxChars: number,
    startOrdinal = 0,
    charOffset = 0,
  ) {
    const a = this.attachment(docId, attachmentId)
    if (a.parsed_document_id)
      return {
        ...this.read(a.parsed_document_id, startOrdinal, charOffset, maxChars),
        attachmentRef: a.id,
        documentRef: docId,
        name: a.name,
        isSourceDocument: false,
      }
    if (a.text_content === null)
      throw new AppError('PREVIEW_ONLY', '此附件可在管理页面预览原文件，尚未提取正文；不能声称已读取附件内容')
    const text = a.text_content.slice(offset, offset + maxChars)
    return {
      attachmentRef: a.id,
      documentRef: docId,
      name: a.name,
      mediaType: a.media_type,
      text,
      offset,
      nextOffset: offset + text.length < a.text_content.length ? offset + text.length : null,
      totalChars: a.text_content.length,
      isSourceDocument: false,
    }
  }
  folders() {
    return this.all<Folder>('SELECT * FROM folders ORDER BY name,id')
  }
  deleteAttachment(docId: string, attachmentId: string) {
    return this.transaction(() => {
      const before = this.attachment(docId, attachmentId)
      this.run('DELETE FROM attachments_fts WHERE attachment_id=?', attachmentId)
      this.run('DELETE FROM attachments WHERE id=? AND document_id=?', attachmentId, docId)
      this.audit('browser', 'detach_attachment', docId, before, null)
    })
  }
  removeDocument(docId: string) {
    return this.removeDocuments([docId])
  }
  removeDocuments(docIds: string[]) {
    return this.transaction(() => {
      for (const docId of new Set(docIds)) {
        const before = this.document(docId)
        const sets = this.all<{ set_id: string }>(
          'SELECT set_id FROM set_documents WHERE document_id=?',
          docId,
        )
        for (const s of sets) this.run('UPDATE sets SET version=version+1 WHERE id=?', s.set_id)
        this.run('DELETE FROM set_documents WHERE document_id=?', docId)
        this.run('UPDATE documents SET in_library=0,version=version+1 WHERE id=?', docId)
        this.audit(
          'browser',
          'remove_from_library',
          docId,
          { document: before, setIds: sets.map((s) => s.set_id) },
          null,
        )
      }
    })
  }
  deleteSet(setId: string) {
    return this.transaction(() => {
      const before = this.getSet(setId)
      const keyIds = this.all<{ key_id: string }>('SELECT key_id FROM key_sets WHERE set_id=?', setId)
      this.run('DELETE FROM sets WHERE id=?', setId)
      this.audit('browser', 'delete_set', null, { ...before, keyIds }, null)
    })
  }
  deleteFolder(folderId: string, kind: 'documents' | 'sets') {
    return this.transaction(() => {
      const table = kind === 'sets' ? 'set_folders' : 'folders'
      const folder = kind === 'sets' ? this.setFolder(folderId) : this.folder(folderId)
      const children = this.all<{ id: string; name: string }>(
        `SELECT id,name FROM ${table} WHERE parent_id=?`,
        folderId,
      )
      for (const child of children) {
        if (this.get(`SELECT id FROM ${table} WHERE parent_id IS ? AND name=?`, folder.parent_id, child.name))
          throw new AppError(
            'CONFLICT',
            `上级目录已有同名「${child.name}」，请先改名或移动，再删除此目录`,
            409,
          )
      }
      if (kind === 'sets') {
        this.run(
          'UPDATE sets SET folder_id=?,version=version+1 WHERE folder_id=?',
          folder.parent_id,
          folderId,
        )
        this.run('DELETE FROM key_set_folders WHERE folder_id=?', folderId)
        this.run('UPDATE set_folders SET parent_id=? WHERE parent_id=?', folder.parent_id, folderId)
      } else {
        for (const { document_id } of this.all<{ document_id: string }>(
          'SELECT document_id FROM document_folders WHERE folder_id=?',
          folderId,
        )) {
          const before = this.document(document_id)
          this.writeDocumentFolders(
            document_id,
            [
              ...before.folder_ids.filter((id) => id !== folderId),
              ...(folder.parent_id ? [folder.parent_id] : []),
            ],
            'browser',
          )
        }
        this.run(
          'UPDATE folders SET parent_id=?,version=version+1 WHERE parent_id=?',
          folder.parent_id,
          folderId,
        )
        this.bumpTaxonomy()
      }
      this.run(`DELETE FROM ${table} WHERE id=?`, folderId)
      this.audit('browser', 'delete_' + table, null, { folder, children }, { promotedTo: folder.parent_id })
    })
  }
  folder(folderId: string): Folder {
    const row = this.get<Folder>('SELECT * FROM folders WHERE id=?', folderId)
    if (!row) throw new AppError('NOT_FOUND', '分类不存在', 404)
    return row
  }
  folderPath(folderId: string | null): string {
    if (folderId === null) return '未分类'
    const f = this.folder(folderId)
    return (f.parent_id ? `${this.folderPath(f.parent_id)} / ` : '') + f.name
  }
  createFolder(name: string, parentId: string | null, actor = 'browser', forcedId = id('folder')) {
    if (parentId) this.folder(parentId)
    if (this.get('SELECT id FROM folders WHERE name=? AND parent_id IS ?', name, parentId))
      throw new AppError('CONFLICT', '该位置已有同名分类', 409)
    this.run(
      'INSERT INTO folders(id,name,parent_id,created_by) VALUES (?,?,?,?)',
      forcedId,
      name,
      parentId,
      actor,
    )
    this.bumpTaxonomy()
    return this.folder(forcedId)
  }
  renameFolder(folderId: string, name: string, actor = 'browser') {
    const before = this.folder(folderId)
    if (
      this.get(
        'SELECT id FROM folders WHERE name=? AND parent_id IS ? AND id<>?',
        name,
        before.parent_id,
        folderId,
      )
    )
      throw new AppError('CONFLICT', '已有同名分类', 409)
    this.run('UPDATE folders SET name=?,version=version+1 WHERE id=?', name, folderId)
    this.bumpTaxonomy()
    this.audit(actor, 'rename_folder', null, before, this.folder(folderId))
  }
  move(docId: string, folderId: string | null, actor = 'browser') {
    // Legacy move means explicit replacement, not the default categorization action.
    const write = () => this.writeDocumentFolders(docId, folderId ? [folderId] : [], actor)
    return this.db.isTransaction ? write() : this.transaction(write)
  }
  private writeDocumentFolders(docId: string, folderIds: string[], actor: string) {
    const before = this.document(docId),
      next = [...new Set(folderIds)].sort()
    next.forEach((f) => this.folder(f))
    if (JSON.stringify(before.folder_ids) === JSON.stringify(next)) return before
    this.run('DELETE FROM document_folders WHERE document_id=?', docId)
    next.forEach((f) => this.run('INSERT INTO document_folders VALUES (?,?)', docId, f))
    const legacy = before.folder_id && next.includes(before.folder_id) ? before.folder_id : (next[0] ?? null)
    this.run('UPDATE documents SET folder_id=?,version=version+1 WHERE id=?', legacy, docId)
    this.audit(actor, 'update_document_folders', docId, { folderIds: before.folder_ids }, { folderIds: next })
    return this.document(docId)
  }
  private editDocumentFolders(
    docId: string,
    folderIds: string[],
    mode: 'add' | 'remove' | 'replace',
    actor: string,
  ) {
    const before = this.document(docId)
    folderIds.forEach((f) => this.folder(f))
    return this.writeDocumentFolders(
      docId,
      mode === 'add'
        ? [...before.folder_ids, ...folderIds]
        : mode === 'remove'
          ? before.folder_ids.filter((f) => !folderIds.includes(f))
          : folderIds,
      actor,
    )
  }
  changeDocumentFolders(
    docIds: string[],
    folderIds: string[],
    mode: 'add' | 'remove' | 'replace',
    expectedVersions?: Record<string, number>,
  ) {
    return this.transaction(() => {
      if (expectedVersions)
        for (const d of new Set(docIds)) {
          if (!Object.hasOwn(expectedVersions, d))
            throw new AppError('VERSION_CONFLICT', '缺少文献版本，请刷新后重试', 409)
          this.checkVersion(this.document(d), expectedVersions[d])
        }
      return [...new Set(docIds)].map((d) => this.editDocumentFolders(d, folderIds, mode, 'browser'))
    })
  }
  addDocument(input: {
    filename: string
    format: 'pdf' | 'epub'
    hash: string
    folderId?: string | null
    folderIds?: string[]
    setIds: string[]
    asAttachment?: boolean
  }) {
    return this.transaction(() => {
      const folderIds = [
        ...new Set([...(input.folderIds ?? []), ...(input.folderId ? [input.folderId] : [])]),
      ]
      folderIds.forEach((f) => this.folder(f))
      input.setIds.forEach((s) => this.getSet(s))
      const existing = this.get<{ id: string }>('SELECT id FROM documents WHERE hash=?', input.hash)
      const docId = existing?.id ?? id('doc')
      if (existing && !input.asAttachment) this.run('UPDATE documents SET in_library=1 WHERE id=?', docId)
      if (!existing) {
        this.run(
          'INSERT INTO documents(id,title,filename,format,hash,folder_id,state,created_at) VALUES (?,?,?,?,?,?,?,?)',
          docId,
          input.filename.replace(/\.(pdf|epub)$/i, ''),
          input.filename,
          input.format,
          input.hash,
          folderIds[0] ?? null,
          'queued',
          now(),
        )
        if (input.asAttachment) this.run('UPDATE documents SET in_library=0 WHERE id=?', docId)
        const job: Job = {
          id: id('job'),
          documentId: docId,
          format: input.format,
          state: 'queued',
          stage: '等待解析',
          createdAt: now(),
          updatedAt: now(),
        }
        this.saveJob(job)
      }
      // Duplicate import adds chosen memberships, without moving or reparsing the existing file.
      if (existing) {
        if (folderIds.length) this.editDocumentFolders(docId, folderIds, 'add', 'browser')
      } else {
        // Initial memberships are part of creation, not a user edit. Version 1
        // allows the parser/migration to populate the original document title.
        folderIds.forEach((f) => this.run('INSERT INTO document_folders VALUES (?,?)', docId, f))
      }
      input.setIds.forEach((s) => this.run('INSERT OR IGNORE INTO set_documents VALUES (?,?)', s, docId))
      return { document: this.document(docId), duplicate: !!existing }
    })
  }
  /** Editable metadata (display title, authors); original files never change. */
  updateMetadata(
    docId: string,
    patch: { title?: string; authors?: string },
    version: number,
    actor: string,
  ) {
    return this.transaction(() => {
      const before = this.document(docId),
        title = patch.title ?? before.title,
        authors = patch.authors ?? before.authors
      this.checkVersion(before, version)
      if (title === before.title && authors === before.authors) return before
      this.run('UPDATE documents SET title=?,authors=?,version=version+1 WHERE id=?', title, authors, docId)
      this.audit(actor, 'metadata', docId, { title: before.title, authors: before.authors }, { title, authors })
      return this.document(docId)
    })
  }
  rename(docId: string, title: string, version: number, actor: string) {
    return this.updateMetadata(docId, { title }, version, actor)
  }
  saveSummary(docId: string, text: string, version: number, actor: string, source: 'ai' | 'human') {
    return this.transaction(() => {
      const doc = this.document(docId)
      this.checkVersion(doc, version)
      const summary: Summary = {
        text,
        source,
        writer: actor,
        updatedAt: now(),
        contentHash: doc.content_hash,
        stale: doc.state !== 'ready',
      }
      this.run(
        'UPDATE documents SET summary_json=?,version=version+1 WHERE id=?',
        JSON.stringify(summary),
        docId,
      )
      this.audit(actor, 'summary', docId, doc.summary, summary)
      return this.document(docId)
    })
  }
  checkVersion(doc: Document, version: number) {
    if (doc.version !== version)
      throw new AppError('VERSION_CONFLICT', '文献已被修改，请重新读取后再提交', 409)
  }
  getSet(setId: string) {
    const row = this.get<{ id: string; name: string; version: number; folder_id: string | null }>(
      'SELECT * FROM sets WHERE id=?',
      setId,
    )
    if (!row) throw new AppError('NOT_FOUND', '书单不存在', 404)
    return {
      ...row,
      documentIds: this.all<{ document_id: string }>(
        'SELECT document_id FROM set_documents WHERE set_id=?',
        setId,
      ).map((r) => r.document_id),
    }
  }
  sets() {
    return this.all<{ id: string }>('SELECT id FROM sets ORDER BY name,id').map((r) => this.getSet(r.id))
  }
  setFolders() {
    return this.all<{ id: string; name: string; parent_id: string | null }>(
      'SELECT * FROM set_folders ORDER BY name,id',
    )
  }
  setFolder(folderId: string) {
    const folder = this.setFolders().find((f) => f.id === folderId)
    if (!folder) throw new AppError('NOT_FOUND', '书单文件夹不存在', 404)
    return folder
  }
  setFolderPath(folderId: string | null): string {
    if (!folderId) return '未分类'
    const f = this.setFolder(folderId)
    return (f.parent_id ? this.setFolderPath(f.parent_id) + ' / ' : '') + f.name
  }
  saveSetFolder(folderId: string | null, name: string, parentId: string | null) {
    return this.transaction(() => {
      if (folderId) this.setFolder(folderId)
      if (parentId) this.setFolder(parentId)
      let ancestor = parentId
      while (ancestor) {
        if (ancestor === folderId) throw new AppError('INVALID_FOLDER', '不能移动到自己或自己的子目录')
        ancestor = this.setFolder(ancestor).parent_id
      }
      if (this.setFolders().some((f) => f.id !== folderId && f.parent_id === parentId && f.name === name))
        throw new AppError('CONFLICT', '同级已有同名书单文件夹', 409)
      const target = folderId ?? id('setfolder')
      this.run(
        'INSERT INTO set_folders VALUES (?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,parent_id=excluded.parent_id',
        target,
        name,
        parentId,
      )
      this.audit('browser', 'save_set_folder', null, null, { folderId: target, name, parentId })
      return this.setFolder(target)
    })
  }
  setsInFolder(folderId: string, recursive: boolean) {
    this.setFolder(folderId)
    const ids = new Set([folderId])
    if (recursive) {
      let changed = true
      while (changed) {
        changed = false
        for (const f of this.setFolders())
          if (f.parent_id && ids.has(f.parent_id) && !ids.has(f.id)) {
            ids.add(f.id)
            changed = true
          }
      }
    }
    return this.sets().filter((s) => s.folder_id && ids.has(s.folder_id))
  }
  saveSet(setId: string | null, name: string, docIds: string[], folderId: string | null = null) {
    return this.transaction(() => {
      if (folderId) this.setFolder(folderId)
      docIds.forEach((d) => this.document(d))
      const target = setId ?? id('set')
      if (setId) {
        this.getSet(setId)
        this.run('UPDATE sets SET name=?,version=version+1 WHERE id=?', name, setId)
        this.run('DELETE FROM set_documents WHERE set_id=?', setId)
      } else this.run('INSERT INTO sets(id,name) VALUES (?,?)', target, name)
      this.run('UPDATE sets SET folder_id=? WHERE id=?', folderId, target)
      ;[...new Set(docIds)].forEach((d) => this.run('INSERT INTO set_documents VALUES (?,?)', target, d))
      return this.getSet(target)
    })
  }
  key(keyId: string): Key {
    const r = this.get<any>('SELECT * FROM keys WHERE id=?', keyId)
    if (!r || r.revoked) throw new AppError('UNAUTHORIZED', '密钥不存在或已撤销', 401)
    const setIds = this.all<{ set_id: string }>('SELECT set_id FROM key_sets WHERE key_id=?', keyId).map(
      (r) => r.set_id,
    )
    const folderGrants = this.all<{ folder_id: string; recursive: number }>(
      'SELECT folder_id,recursive FROM key_set_folders WHERE key_id=?',
      keyId,
    ).map((r) => ({ folderId: r.folder_id, recursive: !!r.recursive }))
    const { all_books, ...row } = r
    return {
      ...row,
      allBooks: !!all_books,
      permissions: JSON.parse(r.permissions),
      setIds,
      folderGrants,
      effectiveSetIds: all_books
        ? this.all<{ id: string }>('SELECT id FROM sets ORDER BY id').map((s) => s.id)
        : [
            ...new Set([
              ...setIds,
              ...folderGrants.flatMap((g) => this.setsInFolder(g.folderId, g.recursive).map((s) => s.id)),
            ]),
          ],
    }
  }
  keys() {
    return this.all<{ id: string }>('SELECT id FROM keys WHERE revoked=0 ORDER BY created_at DESC').map(
      (r) => {
        const { token_hash, token_secret, ...key } = this.key(r.id)
        return key
      },
    )
  }
  saveKey(
    keyId: string | null,
    name: string,
    perms: Permission[],
    setIds: string[],
    folderGrants: SetFolderGrant[] = [],
    allBooks?: boolean,
  ) {
    return this.transaction(() => {
      folderGrants.forEach((g) => this.setFolder(g.folderId))
      setIds.forEach((s) => this.getSet(s))
      const target = keyId ?? id('key')
      const fullLibrary = allBooks ?? (keyId ? this.key(keyId).allBooks : false)
      if (keyId) {
        this.key(keyId)
        this.run(
          'UPDATE keys SET name=?,permissions=? WHERE id=?',
          name,
          JSON.stringify([...new Set(perms)]),
          keyId,
        )
        this.run('DELETE FROM key_sets WHERE key_id=?', keyId)
      } else {
        const token = `lr_${randomBytes(32).toString('base64url')}`
        this.run(
          'INSERT INTO keys(id,name,token_hash,token_secret,permissions,created_at) VALUES (?,?,?,?,?,?)',
          target,
          name,
          hash(token),
          token,
          JSON.stringify([...new Set(perms)]),
          now(),
        )
      }
      this.run('UPDATE keys SET all_books=? WHERE id=?', fullLibrary ? 1 : 0, target)
      ;[...new Set(setIds)].forEach((s) => this.run('INSERT INTO key_sets VALUES (?,?)', target, s))
      this.run('DELETE FROM key_set_folders WHERE key_id=?', target)
      for (const g of new Map(folderGrants.map((g) => [g.folderId, g])).values())
        this.run('INSERT INTO key_set_folders VALUES (?,?,?)', target, g.folderId, g.recursive ? 1 : 0)
      return this.key(target)
    })
  }
  authenticate(token: string) {
    const row = this.get<{ id: string }>('SELECT id FROM keys WHERE token_hash=? AND revoked=0', hash(token))
    if (!row) throw new AppError('UNAUTHORIZED', '密钥无效或已撤销', 401)
    return this.key(row.id)
  }
  permit(keyId: string, permission: Permission) {
    const key = this.key(keyId)
    if (!key.permissions.includes(permission))
      throw new AppError('FORBIDDEN', `此密钥未开放 ${permission} 权限`, 403)
    return key
  }
  authorizedSets(keyId: string) {
    const k = this.key(keyId)
    return k.effectiveSetIds.map((s) => this.getSet(s))
  }
  resolveSet(keyId: string, setRef?: string) {
    if (setRef === ALL_BOOKS_REF)
      throw new AppError('INVALID_SET', '全部书籍是只读的动态入口，不是真实书单，不能改名、移动或删除', 403)
    const sets = this.authorizedSets(keyId)
    if (!setRef && sets.length === 1) return sets[0]
    const set = sets.find((s) => s.id === setRef)
    if (!set) throw new AppError('SET_REQUIRED', '请调用 reader_list_sets 并使用其中的 setRef', 403)
    return set
  }
  accessible(keyId: string) {
    if (this.key(keyId).allBooks) return new Set(this.libraryDocumentIds())
    return new Set(this.authorizedSets(keyId).flatMap((s) => s.documentIds))
  }
  resolveDocumentSet(keyId: string, setRef?: string) {
    if (setRef === ALL_BOOKS_REF) {
      if (!this.key(keyId).allBooks)
        throw new AppError('FORBIDDEN', '此密钥未授权全部书籍，请使用已授权书单的 setRef', 403)
      return { id: ALL_BOOKS_REF, name: '全部书籍', folder_id: null, documentIds: this.libraryDocumentIds() }
    }
    return this.resolveSet(keyId, setRef)
  }
  authorizeDocument(keyId: string, docId: string, setRef?: string) {
    const allowed = setRef
      ? new Set(this.resolveDocumentSet(keyId, setRef).documentIds)
      : this.accessible(keyId)
    if (!allowed.has(docId)) throw new AppError('FORBIDDEN', '文献不在此密钥的授权范围内', 403)
    return this.document(docId)
  }
  visibleFolders(keyId: string) {
    if (this.key(keyId).allBooks) return this.folders()
    const visible = new Set<string>()
    for (const d of this.accessible(keyId)) {
      for (let f of this.document(d).folder_ids) {
        while (f) {
          visible.add(f)
          f = this.folder(f).parent_id ?? ''
        }
      }
    }
    return this.folders().filter((f) => visible.has(f.id) || f.created_by === keyId)
  }
  saveJob(job: Job) {
    job.updatedAt = now()
    this.run(
      'INSERT INTO jobs VALUES (?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data',
      job.id,
      JSON.stringify(job),
    )
    this.run('UPDATE documents SET state=? WHERE id=?', job.state, job.documentId)
  }
  jobs() {
    return this.all<{ data: string }>('SELECT data FROM jobs ORDER BY rowid').map(
      (r) => JSON.parse(r.data) as Job,
    )
  }
  publicJobs() {
    return this.jobs().map(({ provider, parts, ...j }) => ({
      ...j,
      totalParts: parts?.length ?? 0,
      completedParts: parts?.filter((p) => p.normalized).length ?? 0,
    }))
  }
  publish(
    docId: string,
    value: NormalizedDocument,
    metadata?: { title?: string; authors?: readonly string[] },
  ) {
    this.transaction(() => {
      const doc = this.document(docId)
      this.run('DELETE FROM chunks WHERE document_id=?', docId)
      this.run('DELETE FROM chunks_fts WHERE document_id=?', docId)
      const insert = this.db.prepare('INSERT INTO chunks VALUES (?,?,?)'),
        fts = this.db.prepare('INSERT INTO chunks_fts VALUES (?,?,?,?)')
      for (const b of value.blocks) {
        insert.run(docId, b.ordinal, JSON.stringify(b))
        fts.run(docId, b.ordinal, tokenizeForFts((b.headingPath ?? []).join(' ')), tokenizeForFts(b.text ?? ''))
      }
      this.run(
        'INSERT INTO content VALUES (?,?,?) ON CONFLICT(document_id) DO UPDATE SET outline=excluded.outline,markdown=excluded.markdown',
        docId,
        JSON.stringify(value.outline),
        value.markdown,
      )
      const summary = doc.summary ? { ...doc.summary, stale: doc.summary.contentHash !== value.sha256 } : null
      this.run(
        'UPDATE documents SET state=?,content_hash=?,page_count=?,summary_json=?,title=?,authors=?,version=version+1 WHERE id=?',
        'ready',
        value.sha256,
        value.pageCount ?? null,
        summary ? JSON.stringify(summary) : null,
        doc.version === 1 ? (metadata?.title ?? doc.title) : doc.title,
        metadata?.authors?.join(', ') ?? doc.authors,
        docId,
      )
    })
  }
  outline(docId: string): OutlineItem[] {
    const row = this.get<{ outline: string }>('SELECT outline FROM content WHERE document_id=?', docId)
    if (!row) throw new AppError('NOT_READY', '文献尚未完成解析', 409)
    return JSON.parse(row.outline)
  }
  markdown(docId: string, charOffset = 0, maxChars = 12000) {
    const doc = this.document(docId)
    if (doc.state !== 'ready') throw new AppError('NOT_READY', '文献尚未完成解析', 409)
    const row = this.get<{ markdown: string }>('SELECT markdown FROM content WHERE document_id=?', docId)
    if (!row) throw new AppError('NOT_READY', '文献尚未完成解析', 409)
    if (charOffset > row.markdown.length) throw new AppError('INVALID_CURSOR', 'charOffset 超出正文长度')
    const text = row.markdown.slice(charOffset, charOffset + maxChars)
    return {
      documentRef: doc.id,
      title: doc.title,
      format: doc.format,
      markdown: text,
      charOffset,
      nextOffset: charOffset + text.length < row.markdown.length ? charOffset + text.length : null,
      totalChars: row.markdown.length,
    }
  }
  blocks(docId: string, start = 0, limit = 100): StudyBlock[] {
    return this.all<{ data: string }>(
      'SELECT data FROM chunks WHERE document_id=? AND ordinal>=? ORDER BY ordinal LIMIT ?',
      docId,
      start,
      limit,
    ).map((r) => JSON.parse(r.data))
  }
  blocksInRange(docId: string, startOrdinal: number, endOrdinal: number): StudyBlock[] {
    return this.all<{ data: string }>(
      'SELECT data FROM chunks WHERE document_id=? AND ordinal BETWEEN ? AND ? ORDER BY ordinal',
      docId,
      startOrdinal,
      endOrdinal,
    ).map((r) => JSON.parse(r.data))
  }
  /** Content-addressed image paths referenced by document blocks, in first-appearance order. */
  assetPaths(docId: string): string[] {
    const seen = new Set<string>()
    for (const row of this.all<{ data: string }>(
      `SELECT data FROM chunks WHERE document_id=? AND data LIKE '%"assetPath":"sha256/%' ORDER BY ordinal`,
      docId,
    )) {
      const block = JSON.parse(row.data)
      if (block.type !== 'image' || typeof block.assetPath !== 'string') continue
      seen.add(block.assetPath)
    }
    return [...seen]
  }
  /** Page and caption of the figure block that owns one image asset. */
  figureBlock(docId: string, assetRef: string): { page: number; caption: string } | null {
    for (const row of this.all<{ data: string }>(
      'SELECT data FROM chunks WHERE document_id=? AND data LIKE ? ORDER BY ordinal',
      docId,
      `%"assetPath":"${assetRef}"%`,
    )) {
      const block = JSON.parse(row.data)
      if (block.type === 'image' && block.assetPath === assetRef)
        return { page: Number(block.page) || 0, caption: String(block.text ?? '') }
    }
    return null
  }
  /** First block ordinal at or after a page: lets the structured view open at a known page. */
  ordinalAtPage(docId: string, page: number) {
    const row = this.get<{ ordinal: number }>(
      `SELECT ordinal FROM chunks
        WHERE document_id=? AND CAST(json_extract(data,'$.page') AS INTEGER) >= ?
        ORDER BY ordinal LIMIT 1`,
      docId,
      page,
    )
    return row?.ordinal ?? 0
  }
  private hasBlockBefore(docId: string, beforeOrdinal: number): boolean {
    return Boolean(
      this.get<{ 1: number }>(
        'SELECT 1 FROM chunks WHERE document_id=? AND ordinal < ? LIMIT 1',
        docId,
        beforeOrdinal,
      ),
    )
  }
  read(docId: string, start = 0, charOffset = 0, maxChars = 12000, endOrdinal?: number) {
    const doc = this.document(docId)
    if (doc.state !== 'ready') throw new AppError('NOT_READY', '文献尚未完成解析', 409)
    const rows = this.blocks(docId, start, 64).filter((b) => endOrdinal === undefined || b.ordinal < endOrdinal),
      result: any[] = []
    let remaining = maxChars,
      next: null | { startOrdinal: number; charOffset: number } = null
    for (const block of rows) {
      const offset = block.ordinal === start ? charOffset : 0
      if (offset > block.text.length) throw new AppError('INVALID_CURSOR', 'charOffset 超出段落长度')
      const text = block.text.slice(offset, offset + remaining)
      result.push({ ...block, text, charOffset: offset })
      remaining -= text.length
      if (offset + text.length < block.text.length) {
        next = { startOrdinal: block.ordinal, charOffset: offset + text.length }
        break
      }
      if (remaining <= 0) {
        if (
          (endOrdinal === undefined || block.ordinal + 1 < endOrdinal) &&
          this.blocks(docId, block.ordinal + 1, 1).length
        )
          next = { startOrdinal: block.ordinal + 1, charOffset: 0 }
        break
      }
    }
    if (
      !next &&
      rows.length === 64 &&
      (endOrdinal === undefined || rows[63].ordinal + 1 < endOrdinal) &&
      this.blocks(docId, rows[63].ordinal + 1, 1).length
    )
      next = { startOrdinal: rows[63].ordinal + 1, charOffset: 0 }
    const firstOrdinal = result.length > 0 ? result[0].ordinal : start
    const prev = firstOrdinal > 0 && this.hasBlockBefore(docId, firstOrdinal) ? firstOrdinal : null
    return { documentRef: docId, blocks: result, next, prev, truncated: next !== null }
  }
  /** Reads up to maxChars of blocks immediately preceding beforeOrdinal, in ascending order. */
  readBefore(docId: string, beforeOrdinal: number, maxChars = 12000) {
    const doc = this.document(docId)
    if (doc.state !== 'ready') throw new AppError('NOT_READY', '文献尚未完成解析', 409)
    if (beforeOrdinal <= 0) return { documentRef: docId, blocks: [], prev: null }
    const rows = this.all<{ data: string }>(
      'SELECT data FROM chunks WHERE document_id=? AND ordinal < ? ORDER BY ordinal DESC LIMIT 64',
      docId,
      beforeOrdinal,
    ).map((r) => JSON.parse(r.data) as StudyBlock)
    const result: any[] = []
    let remaining = maxChars
    for (const block of rows) {
      result.push({ ...block, charOffset: 0 })
      remaining -= block.text.length
      if (remaining <= 0) break
    }
    result.reverse()
    const prev =
      result.length > 0 && result[0].ordinal > 0 && this.hasBlockBefore(docId, result[0].ordinal)
        ? result[0].ordinal
        : null
    return { documentRef: docId, blocks: result, prev }
  }
  search(docIds: string[], query: string, limit = 10, offset = 0, noteParents: string[] = []) {
    if (docIds.length === 0) return { results: [], nextOffset: null }
    const terms = [
      ...new Set(
        [...ftsSegmenter.segment(query)]
          .filter((s) => s.isWordLike)
          .map((s) => s.segment),
      ),
    ].slice(0, 24)
    if (!terms.length) return { results: [], nextOffset: null }
    const quoted = terms.map((t) => `"${t.replaceAll('"', '""')}"`)
    const orMatch = quoted.join(' OR ')
    const andMatch = quoted.length > 1 ? quoted.join(' AND ') : null
    const docPlaceholders = docIds.map(() => '?').join(',')
    const notePlaceholders = noteParents.map(() => '?').join(',')
    const branches: string[] = []
    const params: any[] = []
    if (andMatch) {
      branches.push(
        `SELECT document_id,ordinal,NULL AS attachment_id,0 AS tier,bm25(chunks_fts, 0.0, 0.0, 2.5, 1.0) AS rank FROM chunks_fts WHERE chunks_fts MATCH ? AND document_id IN (${docPlaceholders})`,
      )
      params.push(andMatch, ...docIds)
      if (noteParents.length) {
        branches.push(
          `SELECT document_id,0 AS ordinal,attachment_id,0 AS tier,bm25(attachments_fts) AS rank FROM attachments_fts WHERE attachments_fts MATCH ? AND document_id IN (${notePlaceholders})`,
        )
        params.push(andMatch, ...noteParents)
      }
    }
    const fallbackTier = andMatch ? 1 : 0
    branches.push(
      `SELECT document_id,ordinal,NULL AS attachment_id,${fallbackTier} AS tier,bm25(chunks_fts, 0.0, 0.0, 2.5, 1.0) AS rank FROM chunks_fts WHERE chunks_fts MATCH ? AND document_id IN (${docPlaceholders})`,
    )
    params.push(orMatch, ...docIds)
    if (noteParents.length) {
      branches.push(
        `SELECT document_id,0 AS ordinal,attachment_id,${fallbackTier} AS tier,bm25(attachments_fts) AS rank FROM attachments_fts WHERE attachments_fts MATCH ? AND document_id IN (${notePlaceholders})`,
      )
      params.push(orMatch, ...noteParents)
    }
    const sql =
      branches.length === 1
        ? `${branches[0]} ORDER BY rank,document_id,CAST(ordinal AS INTEGER) LIMIT ? OFFSET ?`
        : `SELECT document_id,ordinal,attachment_id,MIN(tier) AS tier,MIN(rank) AS rank FROM (${branches.join(' UNION ALL ')}) GROUP BY document_id,ordinal,attachment_id ORDER BY tier,rank,document_id,CAST(ordinal AS INTEGER),attachment_id LIMIT ? OFFSET ?`
    params.push(limit + 1, offset)
    const rows = this.all<any>(sql, ...params)
    return {
      results: rows.slice(0, limit).map((r) => {
        if (r.attachment_id) {
          const att = this.attachment(r.document_id, r.attachment_id)
          const snippet = centeredSnippet(att.text_content ?? '', terms, 1000)
          return {
            documentRef: r.document_id,
            attachmentRef: r.attachment_id,
            title: att.name,
            sourceKind: 'attachment-note',
            offset: 0,
            text: snippet.text,
            snippetTruncated: snippet.truncated,
          }
        }
        const ordinal = Number(r.ordinal)
        const maxNeighbors = 2
        const maxEqLen = 600
        const window = this.blocksInRange(r.document_id, Math.max(0, ordinal - maxNeighbors), ordinal + maxNeighbors)
        const hitIdx = window.findIndex((x) => x.ordinal === ordinal)
        const b = hitIdx >= 0 ? window[hitIdx]! : this.blocks(r.document_id, ordinal, 1)[0]
        const adjacentEquations: Array<{
          ordinal: number
          position: 'before' | 'after'
          text: string
          truncated: boolean
        }> = []
        if (hitIdx >= 0) {
          const before: typeof adjacentEquations = []
          for (let i = hitIdx - 1; i >= 0 && before.length < maxNeighbors; i -= 1) {
            const nb = window[i]!
            if (nb.type !== 'equation') break
            const raw = nb.text?.trim() ?? ''
            if (!raw) continue
            const truncated = raw.length > maxEqLen
            before.unshift({
              ordinal: nb.ordinal,
              position: 'before',
              text: truncated ? raw.slice(0, maxEqLen) : raw,
              truncated,
            })
          }
          const after: typeof adjacentEquations = []
          for (let i = hitIdx + 1; i < window.length && after.length < maxNeighbors; i += 1) {
            const nb = window[i]!
            if (nb.type !== 'equation') break
            const raw = nb.text?.trim() ?? ''
            if (!raw) continue
            const truncated = raw.length > maxEqLen
            after.push({
              ordinal: nb.ordinal,
              position: 'after',
              text: truncated ? raw.slice(0, maxEqLen) : raw,
              truncated,
            })
          }
          adjacentEquations.push(...before, ...after)
        }
        const snippet = centeredSnippet(b?.text ?? '', terms, 1000)
        return {
          documentRef: r.document_id,
          title: this.document(r.document_id).title,
          startOrdinal: ordinal,
          page: b.page,
          headingPath: b.headingPath,
          text: snippet.text,
          snippetTruncated: snippet.truncated,
          adjacentEquations: adjacentEquations.length ? adjacentEquations : undefined,
        }
      }),
      nextOffset: rows.length > limit ? offset + limit : null,
    }
  }
  propose(keyId: string, operations: Operation[], reason: string): OrganizationProposal {
    this.permit(keyId, 'organize')
    const visible = new Set(this.visibleFolders(keyId).map((f) => f.id)),
      known = new Map<string, string>(),
      versions: Record<string, number> = {},
      lines: string[] = []
    const memberships = new Map<string, string[]>()
    const folderLabel = (ref: string | null): string => {
      if (ref === null) return '未分类'
      if (known.has(ref)) return known.get(ref)!
      if (!visible.has(ref)) throw new AppError('FORBIDDEN', '目标分类不在可见范围内', 403)
      return this.folderPath(ref)
    }
    for (const op of operations) {
      if (op.kind === 'create_folder') {
        if (known.has(op.temporaryRef)) throw new AppError('INVALID_PLAN', '新增分类标识重复')
        const parent = op.parentRef ? folderLabel(op.parentRef) : ''
        const path = (parent ? `${parent} / ` : '') + op.name
        known.set(op.temporaryRef, path)
        lines.push(`创建分类「${path}」`)
      }
      if ('documentRef' in op) {
        const doc = this.authorizeDocument(keyId, op.documentRef)
        versions[doc.id] = doc.version
        const before = memberships.get(doc.id) ?? doc.folder_ids
        const targets = [
          ...new Set(op.kind === 'move_document' ? (op.folderRef ? [op.folderRef] : []) : op.folderRefs),
        ]
        targets.forEach(folderLabel)
        const next =
          op.kind === 'add_document_folders'
            ? [...new Set([...before, ...targets])]
            : op.kind === 'remove_document_folders'
              ? before.filter((f) => !targets.includes(f))
              : targets
        const labels = (ids: string[]) =>
          ids.length ? ids.map((f) => `「${folderLabel(f)}」`).join('、') : '未分类'
        const action =
          op.kind === 'add_document_folders'
            ? `添加分类 ${labels(targets)}（保留其他分类）`
            : op.kind === 'remove_document_folders'
              ? `移出分类 ${labels(targets)}（只解除这些关联）`
              : `替换全部分类为 ${labels(targets)}（移除未保留的分类关联）`
        lines.push(
          `《${doc.title}》：${action}；原分类：${labels(before)}；操作后：${labels(next)}。不更改分类目录结构、书单或密钥授权。`,
        )
        memberships.set(doc.id, next)
      }
      if (op.kind === 'rename_folder') {
        folderLabel(op.folderRef)
        this.assertRenameScope(keyId, op.folderRef)
        lines.push(`将分类「${this.folderPath(op.folderRef)}」重命名为「${op.name}」`)
      }
    }
    const proposal: OrganizationProposal = {
      id: id('plan'),
      keyId,
      keyName: this.key(keyId).name,
      status: 'pending',
      reason,
      operations,
      lines,
      versions,
      taxonomy: this.setting('taxonomy', 0),
      createdAt: now(),
      expiresAt: now() + 86400000,
    }
    this.run('INSERT INTO proposals VALUES (?,?)', proposal.id, JSON.stringify(proposal))
    return proposal
  }
  assertRenameScope(keyId: string, folderId: string) {
    const allowed = this.accessible(keyId),
      affected = new Set([folderId])
    let changed = true
    while (changed) {
      changed = false
      for (const f of this.folders())
        if (f.parent_id && affected.has(f.parent_id) && !affected.has(f.id)) {
          affected.add(f.id)
          changed = true
        }
    }
    if (this.listDocuments().some((d) => d.folder_ids.some((f) => affected.has(f)) && !allowed.has(d.id)))
      throw new AppError('FORBIDDEN', '该分类包含未授权文献，不能通过此密钥重命名', 403)
  }
  proposals() {
    return this.all<{ data: string }>('SELECT data FROM proposals ORDER BY rowid DESC').map(
      (r) => JSON.parse(r.data) as Proposal,
    )
  }
  proposal(planId: string) {
    const p = this.proposals().find((p) => p.id === planId)
    if (!p) throw new AppError('NOT_FOUND', '方案不存在', 404)
    return p
  }
  archiveProposal(planId: string, archived: boolean): Proposal {
    return this.transaction(() => {
      const p = this.proposal(planId)
      if (p.status !== 'executed' && p.status !== 'rejected')
        throw new AppError('CONFLICT', '请先确认或拒绝方案，再归档', 409)
      if (Boolean(p.archivedAt) === archived) return p
      if (archived) p.archivedAt = now()
      else delete p.archivedAt
      this.run('UPDATE proposals SET data=? WHERE id=?', JSON.stringify(p), p.id)
      this.audit('browser', archived ? 'archive_plan' : 'restore_plan', null, { id: p.id }, { archived })
      return p
    })
  }
  decide(planId: string, approve: boolean): Proposal {
    return this.transaction(() => {
      const p = this.proposal(planId)
      if (p.status !== 'pending') throw new AppError('CONFLICT', '该方案已处理', 409)
      if (approve) {
        if (now() > p.expiresAt) throw new AppError('EXPIRED', '方案已过期，请重新生成', 409)
        if (p.category === 'folder_cleanup') {
          executeFolderCleanup(this, p)
        } else if (isManagementProposal(p)) {
          executeManagement(this, p)
        } else {
          this.permit(p.keyId, 'organize')
          if (p.taxonomy !== this.setting('taxonomy', 0))
            throw new AppError('VERSION_CONFLICT', '分类结构已变化，请重新生成方案', 409)
          Object.entries(p.versions).forEach(([d, v]) =>
            this.checkVersion(this.authorizeDocument(p.keyId, d), v),
          )
          // Revalidate target visibility too: key scope may change after proposal creation.
          const visible = new Set(this.visibleFolders(p.keyId).map((f) => f.id)),
            planned = new Set<string>()
          const checkFolder = (ref: string | null) => {
            if (ref && !visible.has(ref) && !planned.has(ref))
              throw new AppError('FORBIDDEN', '目标分类已不在可见范围内，请重新生成方案', 403)
          }
          for (const op of p.operations) {
            if (op.kind === 'create_folder') {
              checkFolder(op.parentRef)
              planned.add(op.temporaryRef)
            } else if ('folderRef' in op) checkFolder(op.folderRef)
            else op.folderRefs.forEach(checkFolder)
          }
          const refs = new Map<string, string>()
          for (const op of p.operations) {
            if (op.kind === 'create_folder') {
              const f = this.createFolder(
                op.name,
                op.parentRef ? (refs.get(op.parentRef) ?? op.parentRef) : null,
                p.keyId,
              )
              refs.set(op.temporaryRef, f.id)
            } else if (op.kind === 'rename_folder') {
              this.assertRenameScope(p.keyId, op.folderRef)
              this.renameFolder(op.folderRef, op.name, p.keyId)
            } else {
              this.authorizeDocument(p.keyId, op.documentRef)
              const targets =
                op.kind === 'move_document' ? (op.folderRef ? [op.folderRef] : []) : op.folderRefs
              this.editDocumentFolders(
                op.documentRef,
                targets.map((f) => refs.get(f) ?? f),
                op.kind === 'add_document_folders'
                  ? 'add'
                  : op.kind === 'remove_document_folders'
                    ? 'remove'
                    : 'replace',
                p.keyId,
              )
            }
          }
        }
        p.status = 'executed'
        p.results = p.lines.map((l) => `已完成：${l}`)
      } else p.status = 'rejected'
      this.run('UPDATE proposals SET data=? WHERE id=?', JSON.stringify(p), p.id)
      this.audit(
        'browser',
        approve ? 'approve_plan' : 'reject_plan',
        null,
        { id: p.id },
        { status: p.status },
      )
      return p
    })
  }
}
