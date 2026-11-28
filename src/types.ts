import { z } from 'zod'
export const permissions = [
  'read',
  'export',
  'rename',
  'summary',
  'organize',
  'manage_library_folders',
  'manage_sets',
  'manage_attachments',
] as const
export type Permission = (typeof permissions)[number]
export const label = z.string().trim().min(1).max(300)
export const ref = z.string().regex(/^[a-z]+_[a-zA-Z0-9_-]{8,64}$/)
// A virtual reading view, never a persisted/mutable booklist.
export const ALL_BOOKS_REF = 'set_all_library'
export const setFolderGrantSchema = z.object({ folderId: ref, recursive: z.boolean().default(true) }).strict()
export type SetFolderGrant = z.infer<typeof setFolderGrantSchema>
export const keySchema = z
  .object({
    name: label,
    permissions: z.array(z.enum(permissions)),
    setIds: z.array(ref),
    folderGrants: z.array(setFolderGrantSchema).default([]),
    allBooks: z.boolean().optional(),
  })
  .strict()
export const setSchema = z
  .object({ name: label, documentIds: z.array(ref), folderId: ref.nullable().default(null) })
  .strict()
export const folderSchema = z.object({ name: label, parentId: ref.nullable().default(null) }).strict()
export const folderMembershipSchema = z
  .object({
    documentIds: z.array(ref).min(1).max(10000),
    folderIds: z.array(ref).max(1000),
    mode: z.enum(['add', 'remove', 'replace']),
    expectedVersions: z.record(ref, z.number().int().positive()).optional(),
  })
  .strict()
  .refine((a) => a.mode === 'replace' || a.folderIds.length > 0, '请选择至少一个分类')
const plannedFolderRef = z.union([ref, z.string().regex(/^new_[a-zA-Z0-9_-]{1,60}$/)])
export const operationSchema = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('create_folder'),
      temporaryRef: z.string().regex(/^new_[a-zA-Z0-9_-]{1,60}$/),
      name: label,
      parentRef: z.string().nullable().default(null),
    })
    .strict(),
  z.object({ kind: z.literal('rename_folder'), folderRef: ref, name: label }).strict(),
  z.object({ kind: z.literal('move_document'), documentRef: ref, folderRef: z.string().nullable() }).strict(),
  z
    .object({
      kind: z.literal('add_document_folders'),
      documentRef: ref,
      folderRefs: z.array(plannedFolderRef).min(1).max(1000),
    })
    .strict(),
  z
    .object({
      kind: z.literal('remove_document_folders'),
      documentRef: ref,
      folderRefs: z.array(plannedFolderRef).min(1).max(1000),
    })
    .strict(),
  z
    .object({
      kind: z.literal('replace_document_folders'),
      documentRef: ref,
      folderRefs: z.array(plannedFolderRef).max(1000),
    })
    .strict(),
])
export type Operation = z.infer<typeof operationSchema>
export const proposalSchema = z
  .object({ operations: z.array(operationSchema).min(1).max(1000), reason: z.string().max(2000).default('') })
  .strict()
export interface Key {
  id: string
  name: string
  token_hash: string
  token_secret: string
  permissions: Permission[]
  revoked: number
  created_at: number
  setIds: string[]
  folderGrants: SetFolderGrant[]
  effectiveSetIds: string[]
  allBooks: boolean
}
export interface Folder {
  id: string
  name: string
  parent_id: string | null
  version: number
  created_by: string | null
}
export interface Summary {
  text: string
  source: 'ai' | 'human'
  writer: string
  updatedAt: number
  contentHash: string | null
  stale: boolean
}
export interface Document {
  id: string
  title: string
  filename: string
  format: 'pdf' | 'epub'
  hash: string
  folder_id: string | null
  /** All direct memberships. folder_id is a legacy compatibility field only. */
  folder_ids: string[]
  state: string
  version: number
  created_at: number
  authors: string
  page_count: number | null
  content_hash: string | null
  summary: Summary | null
}
export interface Attachment {
  id: string
  document_id: string
  name: string
  media_type: string
  hash: string
  size: number
  created_at: number
  text_content: string | null
  parsed_document_id: string | null
}
export interface Job {
  id: string
  documentId: string
  format: 'pdf' | 'epub'
  state: string
  stage: string
  createdAt: number
  updatedAt: number
  error?: string
  parts?: Part[]
  partIndex?: number
  provider?: MineruSettings
}
export interface Part {
  path: string
  pageOffset: number
  pageCount: number
  batchId?: string
  uploadUrl?: string
  uploaded?: boolean
  resultUrl?: string
  normalized?: boolean
  submitting?: boolean
}
export interface MineruSettings {
  baseUrl: string
  token: string
  model: 'pipeline' | 'vlm'
  language: string
  ocr: boolean
  tables: boolean
  formulas: boolean
  pagesPerTask: number
  paused: boolean
}
export const mineruSchema = z
  .object({
    baseUrl: z.url(),
    token: z.string().max(2048),
    model: z.enum(['pipeline', 'vlm']),
    language: z.string().min(1).max(20),
    ocr: z.boolean(),
    tables: z.boolean(),
    formulas: z.boolean(),
    pagesPerTask: z.number().int().min(1).max(200),
    paused: z.boolean(),
  })
  .strict()
export interface ZoteroSettings {
  port: number
  storageDir: string
}
export const zoteroSettingsSchema = z
  .object({
    port: z.number().int().min(1).max(65535),
    storageDir: z.string().trim().max(1024).default(''),
  })
  .strict()
export interface ServiceSettings {
  port: number
  allowedHosts?: string[]
}
export const serviceSettingsSchema = z
  .object({
    port: z.number().int().min(1).max(65535),
    allowedHosts: z
      .array(
        z
          .string()
          .trim()
          .toLowerCase()
          .regex(/^[a-z0-9.-]{1,253}$/, '域名格式不正确'),
      )
      .max(20)
      .optional(),
  })
  .strict()
export class AppError extends Error {
  constructor(
    public code: string,
    message: string,
    public status = 400,
  ) {
    super(message)
  }
}
export const now = () => Date.now()
