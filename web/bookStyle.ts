export interface BookCloth {
  bg: string
  fg: string
}

const BOOK_CLOTHS: readonly BookCloth[] = [
  { bg: '#1d3557', fg: '#dce7f5' }, // Oxford navy
  { bg: '#5e2a27', fg: '#f2dedc' }, // Burgundy cloth
  { bg: '#264339', fg: '#d8ebe3' }, // Forest cloth
  { bg: '#3e314e', fg: '#e5dcf0' }, // Deep plum
  { bg: '#2d3f4e', fg: '#d9e5ee' }, // Slate ink
  { bg: '#4a3d33', fg: '#ede4dc' }, // Walnut umber
]

function hashSeed(input: string): number {
  let h = 2166136261
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}

export function bookCloth(seed: string): BookCloth {
  return BOOK_CLOTHS[hashSeed(seed || 'book') % BOOK_CLOTHS.length]
}

export function isPaperDocument(doc: { format?: string; page_count?: number | null }): boolean {
  return doc.format === 'pdf' && typeof doc.page_count === 'number' && doc.page_count > 0 && doc.page_count < 80
}

export function slipcaseColors(docIds: string[], fallbackSeed: string): [BookCloth, BookCloth, BookCloth] {
  const c0 = bookCloth(docIds[0] ?? fallbackSeed + ':0')
  const c1 = bookCloth(docIds[1] ?? fallbackSeed + ':1')
  const c2 = bookCloth(docIds[2] ?? fallbackSeed + ':2')
  return [c0, c1, c2]
}
