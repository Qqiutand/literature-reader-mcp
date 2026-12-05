import { beforeEach, describe, expect, it } from 'vitest'
import {
  loadLibraryFilter,
  loadOpenDocument,
  loadReadingPosition,
  saveLibraryFilter,
  saveOpenDocument,
  saveReadingPosition,
} from '../web/readingPosition.ts'

beforeEach(() => {
  const data = new Map<string, string>()
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => void data.set(k, v),
      removeItem: (k: string) => void data.delete(k),
    },
  })
})

describe('reading position memory', () => {
  it('round-trips tab, page and paragraph per document', () => {
    expect(loadReadingPosition('doc_a')).toBeNull()
    saveReadingPosition('doc_a', { tab: 'structured', page: 7, ordinal: 123 })
    saveReadingPosition('doc_b', { tab: 'original', page: 2 })
    expect(loadReadingPosition('doc_a')).toMatchObject({ tab: 'structured', page: 7, ordinal: 123 })
    expect(loadReadingPosition('doc_b')).toMatchObject({ tab: 'original', page: 2, ordinal: undefined })
  })
  it('keeps only the most recent positions', () => {
    for (let i = 0; i < 80; i++) saveReadingPosition('d' + i, { tab: 'original', page: i + 1 })
    expect(loadReadingPosition('d79')).not.toBeNull()
    expect(loadReadingPosition('d0')).toBeNull()
  })
  it('remembers and clears the open document and the library filter', () => {
    saveOpenDocument('doc_a')
    expect(loadOpenDocument()).toBe('doc_a')
    saveOpenDocument(null)
    expect(loadOpenDocument()).toBeNull()
    saveLibraryFilter({ kind: 'set', id: 'set_1' })
    expect(loadLibraryFilter()).toEqual({ kind: 'set', id: 'set_1' })
  })
  it('ignores corrupt storage', () => {
    localStorage.setItem('literature-reader:reading-positions:v1', '{broken')
    expect(loadReadingPosition('doc_a')).toBeNull()
  })
})
