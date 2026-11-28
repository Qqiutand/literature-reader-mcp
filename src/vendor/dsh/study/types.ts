/** Minimal standalone types for the MIT-licensed DSH importers. */
export interface StudyBlock {
  readonly id: string
  readonly ordinal: number
  readonly page: number
  readonly providerPageIndex: number
  readonly type:
    'title' | 'paragraph' | 'list' | 'table' | 'equation' | 'image' | 'code' | 'footnote' | 'other'
  readonly headingPath: readonly string[]
  readonly text: string
  readonly bbox?: readonly [number, number, number, number]
  readonly sourceLocator?: {
    readonly kind: 'epub-xhtml'
    readonly href: string
    readonly spineIndex: number
    readonly startOffset: number
    readonly endOffset: number
    readonly fragment?: string
    readonly printPage?: string
  }
  readonly assetPath?: string
}
export interface OutlineItem {
  readonly id: string
  readonly title: string
  readonly depth: number
  readonly page: number
  readonly startOrdinal: number
  readonly endOrdinal: number
  readonly href?: string
  readonly printPage?: string
}
