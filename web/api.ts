let csrf = ''
let stateEtag = ''
const STATE_CACHE_KEY = 'literature-reader:state-cache:v1'

export function readCachedState(): { snapshot: Snapshot; cached: boolean } {
  try {
    const raw = localStorage.getItem(STATE_CACHE_KEY)
    if (!raw) return { snapshot: empty, cached: false }
    const parsed = JSON.parse(raw)
    if (parsed && Array.isArray(parsed.documents) && Array.isArray(parsed.folders)) {
      return { snapshot: parsed as Snapshot, cached: true }
    }
  } catch {
    // Ignore corrupt or unavailable localStorage.
  }
  return { snapshot: empty, cached: false }
}

function writeCachedState(next: Snapshot) {
  try {
    const compact: Snapshot = {
      ...next,
      documents: next.documents.map((d) =>
        d.summary?.text && d.summary.text.length > 300
          ? { ...d, summary: { ...d.summary, text: d.summary.text.slice(0, 300) + '…' } }
          : d,
      ),
    }
    localStorage.setItem(STATE_CACHE_KEY, JSON.stringify(compact))
  } catch {
    // Ignore quota errors on very large libraries.
  }
}

let recovering: Promise<void> | null = null
/** Service restarts drop the in-memory admin session; re-bootstrap quietly instead of forcing a page reload. */
function recoverSession() {
  recovering ??= bootstrap()
    .then(() => undefined)
    .finally(() => {
      recovering = null
    })
  return recovering
}
async function sessionFetch(input: string, init: RequestInit & { headers?: Record<string, string> } = {}) {
  const send = () => fetch(input, { ...init, headers: { ...init.headers, 'X-Reader-CSRF': csrf } })
  let r = await send()
  if (r.status === 401) {
    await recoverSession()
    r = await send()
  }
  return r
}

export async function fetchState(force = false): Promise<Snapshot | null> {
  const headers: Record<string, string> = {}
  if (!force && stateEtag) headers['If-None-Match'] = stateEtag
  const r = await sessionFetch('/api/state', { headers, cache: 'no-store' })
  if (r.status === 304) return null
  const data = await r.json()
  if (!r.ok) throw new Error(data.error?.message ?? `请求失败：${r.status}`)
  stateEtag = r.headers.get('ETag') ?? ''
  writeCachedState(data)
  return data
}

export async function bootstrap() {
  const r = await fetch('/api/bootstrap')
  if (!r.ok) throw new Error('无法连接管理服务')
  const data = await r.json()
  csrf = data.csrf
  return data
}
export async function api(
  path: string,
  body?: unknown,
  method = body === undefined ? 'GET' : 'POST',
  signal?: AbortSignal,
) {
  const r = await sessionFetch('/api' + path, {
    signal,
    method,
    headers: { 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  const data = await r.json()
  if (!r.ok) throw new Error(data.error?.message ?? `请求失败：${r.status}`)
  return data
}

/** POST a JSON body and save the binary response under `name`. */
export async function download(path: string, body: unknown, name: string) {
  const r = await sessionFetch('/api' + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  if (!r.ok) {
    const data = await r.json().catch(() => ({}))
    throw new Error(data.error?.message ?? `下载失败：${r.status}`)
  }
  const url = URL.createObjectURL(await r.blob()),
    a = document.createElement('a')
  a.href = url
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
export async function upload(file: File, folderIds: string[], setIds: string[]) {
  const q = new URLSearchParams({ name: file.name, setIds: setIds.join(',') })
  if (folderIds.length) q.set('folderIds', folderIds.join(','))
  const r = await sessionFetch('/api/import?' + q, {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream' },
    body: file,
  })
  const data = await r.json()
  if (!r.ok) throw new Error(data.error?.message ?? '上传失败')
  return data
}
export async function uploadAttachment(documentId: string, file: File) {
  const r = await sessionFetch(`/api/documents/${documentId}/attachments?name=${encodeURIComponent(file.name)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream' },
    body: file,
  })
  const data = await r.json()
  if (!r.ok) throw new Error(data.error?.message ?? '附件上传失败')
  return data
}
export const date = (value: number) => new Date(value).toLocaleString('zh-CN', { hour12: false })
export const permissionLabels: Record<string, string> = {
  read: '读取文献',
  export: '导出原文（Markdown／含图片 ZIP）',
  rename: '修改标题',
  summary: '维护概要',
  organize: '管理分类（需确认）',
  manage_library_folders: '全库分类整理（仅清理空目录，需确认）',
  manage_sets: '管理书单（需确认）',
  manage_attachments: '管理附件（需确认）',
}
export const stateLabels: Record<string, string> = {
  queued: '等待解析',
  processing: '解析中',
  ready: '可阅读',
  failed: '失败',
  paused: '等待处理',
}
export interface Snapshot {
  documents: any[]
  folders: any[]
  sets: any[]
  keys: any[]
  jobs: any[]
  proposals: any[]
  setFolders: any[]
}
export const empty: Snapshot = {
  documents: [],
  folders: [],
  sets: [],
  keys: [],
  jobs: [],
  proposals: [],
  setFolders: [],
}
export function folderPath(folders: any[], id: string | null): string {
  if (!id) return '未分类'
  const f = folders.find((f) => f.id === id)
  return f ? (f.parent_id ? folderPath(folders, f.parent_id) + ' / ' : '') + f.name : '未知分类'
}
export function inFolder(folders: any[], documentFolder: string | null, target: string): boolean {
  if (target === 'all') return true
  if (target === 'none') return !documentFolder
  let current = documentFolder
  const seen = new Set()
  while (current && !seen.has(current)) {
    if (current === target) return true
    seen.add(current)
    current = folders.find((f) => f.id === current)?.parent_id
  }
  return false
}
export function documentFolderIds(doc: { folder_ids?: string[]; folder_id?: string | null }): string[] {
  return doc.folder_ids ?? (doc.folder_id ? [doc.folder_id] : [])
}
export function inDocumentFolder(
  folders: any[],
  doc: { folder_ids?: string[]; folder_id?: string | null },
  target: string,
): boolean {
  const ids = documentFolderIds(doc)
  if (target === 'all') return true
  if (target === 'none') return ids.length === 0
  return ids.some((id) => inFolder(folders, id, target))
}
