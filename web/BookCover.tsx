import { useEffect, useRef, useState } from 'react'
import { bookCloth, isPaperDocument, slipcaseColors } from './bookStyle.ts'

export function coverUrl(docId: string, hash?: string): string {
  return `/api/documents/${encodeURIComponent(docId)}/cover` + (hash ? `?v=${hash.slice(0, 8)}` : '')
}

export function BookCover({
  doc,
}: {
  doc: { id: string; title: string; format?: string; page_count?: number | null; hash?: string }
}) {
  const paper = isPaperDocument(doc)
  const cloth = bookCloth(doc.id || doc.title)
  const [loaded, setLoaded] = useState(false)
  const [failed, setFailed] = useState(false)
  const imgRef = useRef<HTMLImageElement>(null)
  const src = coverUrl(doc.id, doc.hash)

  useEffect(() => {
    setFailed(false)
    const img = imgRef.current
    setLoaded(Boolean(img && img.complete && img.naturalWidth > 0))
  }, [src])

  return (
    <span
      className={
        'book-spine ' +
        (paper ? 'paper' : 'cloth') +
        (loaded ? ' has-cover' : '')
      }
      style={paper || loaded ? undefined : { background: cloth.bg, color: cloth.fg }}
      aria-hidden="true"
    >
      <span className="book-spine-fallback">
        {paper ? '§' : (doc.format ?? 'pdf').toUpperCase()}
      </span>
      {!failed && (
        <img
          ref={imgRef}
          className={'book-cover-img' + (loaded ? ' loaded' : '')}
          src={src}
          alt=""
          loading="lazy"
          decoding="async"
          onLoad={() => setLoaded(true)}
          onError={() => setFailed(true)}
        />
      )}
    </span>
  )
}

export function SlipcaseStack({
  docIds,
  docHashes,
  fallbackSeed,
}: {
  docIds: string[]
  docHashes?: Map<string, string>
  fallbackSeed: string
}) {
  const [c0, c1, c2] = slipcaseColors(docIds, fallbackSeed)
  const leadId = docIds[0]
  const [loaded, setLoaded] = useState(false)
  const [failed, setFailed] = useState(false)
  const imgRef = useRef<HTMLImageElement>(null)
  const src = leadId ? coverUrl(leadId, docHashes?.get(leadId)) : ''

  useEffect(() => {
    setFailed(false)
    const img = imgRef.current
    setLoaded(Boolean(leadId && img && img.complete && img.naturalWidth > 0))
  }, [src, leadId])

  return (
    <span className={'set-stack' + (docIds.length === 0 ? ' empty' : '')}>
      <span className="st-back" style={{ background: c2.bg }} />
      <span className="st-mid" style={{ background: c1.bg }} />
      <span
        className={'st-front' + (loaded ? ' has-cover' : '')}
        style={{ background: c0.bg, color: c0.fg }}
      >
        {leadId && !failed && (
          <img
            ref={imgRef}
            className={'set-front-cover' + (loaded ? ' loaded' : '')}
            src={src}
            alt=""
            loading="lazy"
            decoding="async"
            onLoad={() => setLoaded(true)}
            onError={() => setFailed(true)}
          />
        )}
        <em className="st-count">{docIds.length}本</em>
      </span>
    </span>
  )
}
