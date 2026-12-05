/** Remembers where the reader left off so a restart or page reload does not lose the reading state. */
export interface ReadingPosition {
  tab: string
  page?: number
  ordinal?: number
  at: number
}

const POSITIONS_KEY = 'literature-reader:reading-positions:v1'
const OPEN_DOC_KEY = 'literature-reader:open-document:v1'
const FILTER_KEY = 'literature-reader:library-filter:v1'
const MAX_POSITIONS = 60

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key)
    return raw ? (JSON.parse(raw) as T) : fallback
  } catch {
    return fallback
  }
}
function writeJson(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch {
    // Remembering the position is a convenience; ignore quota or privacy-mode failures.
  }
}

export function loadReadingPosition(docId: string): ReadingPosition | null {
  const entry = readJson<Record<string, ReadingPosition>>(POSITIONS_KEY, {})[docId]
  if (!entry || typeof entry.tab !== 'string') return null
  return {
    tab: entry.tab,
    page: Number.isFinite(entry.page) ? entry.page : undefined,
    ordinal: Number.isFinite(entry.ordinal) ? entry.ordinal : undefined,
    at: Number(entry.at) || 0,
  }
}

export function saveReadingPosition(docId: string, position: Omit<ReadingPosition, 'at'>) {
  const all = readJson<Record<string, ReadingPosition>>(POSITIONS_KEY, {})
  delete all[docId]
  all[docId] = { ...position, at: Date.now() }
  // The just-saved entry is re-inserted last, so insertion order is recency order even within one millisecond.
  const keep = Object.entries(all).slice(-MAX_POSITIONS)
  writeJson(POSITIONS_KEY, Object.fromEntries(keep))
}

export function loadOpenDocument(): string | null {
  const id = readJson<string | null>(OPEN_DOC_KEY, null)
  return typeof id === 'string' && id ? id : null
}
export function saveOpenDocument(id: string | null) {
  if (id) writeJson(OPEN_DOC_KEY, id)
  else {
    try {
      localStorage.removeItem(OPEN_DOC_KEY)
    } catch {
      // Ignore storage failures.
    }
  }
}

export interface LibraryFilter {
  kind: string
  id: string
}
export function loadLibraryFilter(): LibraryFilter | null {
  const value = readJson<LibraryFilter | null>(FILTER_KEY, null)
  return value && typeof value.kind === 'string' && typeof value.id === 'string' ? value : null
}
export function saveLibraryFilter(filter: LibraryFilter) {
  writeJson(FILTER_KEY, filter)
}
