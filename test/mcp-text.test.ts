import { describe, expect, it } from 'vitest'
import { writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { renderToolContent, renderToolText } from '../src/mcp-text.ts'

const block = (over: Record<string, unknown>) => ({
  id: 'f'.repeat(64),
  ordinal: 0,
  page: 1,
  providerPageIndex: 0,
  type: 'paragraph',
  headingPath: ['Chapter 1'],
  bbox: [113, 88, 706, 142],
  charOffset: 0,
  text: '',
  ...over,
})

describe('readable tool text', () => {
  it('renders passages as prose with real headings, page markers and a cursor, without block ids', () => {
    const text = renderToolText('reader_read_passage', {
      blocks: [
        block({ type: 'title', text: 'Chapter 1 An Invitation', headingPath: [] }),
        block({ ordinal: 1, text: 'First paragraph.' }),
        block({ ordinal: 2, type: 'title', text: '1.1 Section', headingPath: ['Chapter 1 An Invitation'] }),
        block({ ordinal: 3, page: 4, text: 'Later paragraph.' }),
      ],
      next: { startOrdinal: 3, charOffset: 0 },
      truncated: true,
    })!

    expect(text).toContain('\n\n# Chapter 1 An Invitation\n\n')
    expect(text).toContain('\n\n## 1.1 Section\n\n')
    expect(text).toContain('[p.1]')
    expect(text).toContain('[p.4]')
    expect(text).toContain('First paragraph.')
    expect(text).toContain('Later paragraph.')
    expect(text).toContain('startOrdinal=3 charOffset=0')
    // No JSON envelope and no render metadata.
    expect(text.startsWith('{')).toBe(false)
    expect(text).not.toContain('providerPageIndex')
    expect(text).not.toContain('charOffset=0 }')
    expect(text).not.toContain('f'.repeat(64))
    expect(text).not.toContain('bbox')
    // Real blank lines separate paragraphs.
    expect(text).toContain('\n\n')
  })

  it('labels non-prose blocks instead of leaking their coordinates', () => {
    const text = renderToolText('reader_read_passage', {
      blocks: [
        block({ type: 'table', text: '| a | b |' }),
        block({ type: 'equation', text: 'x = y + z' }),
        block({ type: 'image', text: 'Figure 1' }),
      ],
      next: null,
    })!
    expect(text).toContain('[表]')
    expect(text).toContain('[公式] x = y + z')
    expect(text).toContain('[图] Figure 1')
    expect(text).not.toContain('providerPageIndex')
  })

  it.each(['reader_read_passage', 'reader_read_attachment'])(
    '%s keeps uncaptioned and whitespace-only image blocks, but skips empty prose',
    (name) => {
      const refs = ['a', 'b', 'c'].map((c) => `sha256/${c.repeat(64)}`)
      const text = renderToolText(name, {
        name: 'diagrams.pdf',
        blocks: [
          block({ page: 99, text: '   ' }),
          block({ page: 7, type: 'image', text: '', assetPath: refs[0] }),
          block({ page: 7, type: 'image', text: ' \n ', assetPath: refs[1] }),
          block({ page: 7, type: 'image', text: 'FIGURE 5.5', assetPath: refs[2] }),
        ],
        next: null,
      })!
      expect([...text.matchAll(/assetRef=(sha256\/[a-f0-9]{64})/g)].map((m) => m[1])).toEqual(refs)
      expect(text.match(/\[图\] \(无图题\)/g)).toHaveLength(2)
      expect(text).toContain('[p.7]')
      expect(text).not.toContain('[p.99]')
    },
  )

  it('returns raw markdown for export rather than an escaped JSON string', () => {
    const text = renderToolText('reader_export_markdown', {
      documentRef: 'doc_x',
      title: 'An Invitation to Compressive Sensing',
      format: 'pdf',
      charOffset: 0,
      nextOffset: 1200,
      totalChars: 5000,
      markdown: '# Chapter 1\n\nA paragraph.\n\n- item',
      assets: [{ assetRef: 'sha256/ab', path: 'images/ab.png', mediaType: 'image/png', size: 2048 }],
    })!

    expect(text).not.toContain('\\n')
    expect(text).toContain('charOffset=1200')
    expect(text).toContain('images/ab.png')
    const body = text.split('---')[1]
    expect(body).toContain('# Chapter 1')
    expect(body).toContain('- item')
    expect(body).toContain('\n\nA paragraph.\n\n')
  })

  it('renders the outline and summary as indented text', () => {
    const text = renderToolText('reader_get_outline', {
      document: { title: 'Book', format: 'pdf', state: 'ready', version: 2 },
      summary: { text: 'A short summary.' },
      outline: {
        items: [
          { id: 'a', title: 'Chapter 1', depth: 1, page: 1, startOrdinal: 0 },
          { id: 'b', title: '1.1 Section', depth: 2, page: 3, startOrdinal: 12 },
        ],
        nextOffset: null,
        total: 2,
      },
    })!
    expect(text).toContain('## 概要（AI 生成，不是原文）')
    expect(text).toContain('A short summary.')
    expect(text).toContain('- p.1 Chapter 1 · startOrdinal=0')
    expect(text).toContain('  - p.3 1.1 Section · startOrdinal=12')
  })

  it('renders search hits as a readable list with the cursor for the next page', () => {
    const text = renderToolText('reader_search_passages', {
      results: [
        { documentRef: 'doc_a', title: 'Book A', startOrdinal: 7, page: 5, text: 'matched passage', snippetTruncated: false },
        {
          documentRef: 'doc_b',
          attachmentRef: 'att_1',
          title: 'notes.md',
          sourceKind: 'attachment-note',
          offset: 0,
          text: 'note text',
        },
      ],
      nextOffset: 2,
    })!
    expect(text).toContain('[命中 2 条 · 继续请传 offset=2]')
    expect(text).toContain('1. Book A · p.5 · startOrdinal=7 · doc_a')
    expect(text).toContain('matched passage')
    expect(text).toContain('attachmentRef=att_1')
  })

  it('renders adjacent equation blocks before and after a search hit in reading order', () => {
    const text = renderToolText('reader_search_passages', {
      results: [
        {
          documentRef: 'doc_a',
          title: 'Book A',
          startOrdinal: 10,
          page: 12,
          text: 'where the cone satisfies the descent condition:',
          snippetTruncated: false,
          adjacentEquations: [
            { ordinal: 9, position: 'before', text: 'y = A x + e', truncated: false },
            { ordinal: 11, position: 'after', text: '\\|x\\|_1 \\le t', truncated: true },
          ],
        },
      ],
      nextOffset: null,
    })!
    const beforeIdx = text.indexOf('   [公式] y = A x + e')
    const hitIdx = text.indexOf('   where the cone satisfies the descent condition:')
    const afterIdx = text.indexOf('   [公式] \\|x\\|_1 \\le t …')
    expect(beforeIdx).toBeGreaterThan(-1)
    expect(hitIdx).toBeGreaterThan(beforeIdx)
    expect(afterIdx).toBeGreaterThan(hitIdx)
  })

  it('keeps structured tools on their JSON representation', () => {
    for (const name of [
      'reader_list_sets',
      'reader_list_documents',
      'reader_list_library_folders',
      'reader_propose_organization',
      'reader_get_organization_status',
    ])
      expect(renderToolText(name, { items: [] })).toBeNull()
  })

  it('keeps the asset handle on [图] lines so the picture can be opened later', () => {
    const text = renderToolText('reader_read_passage', {
      blocks: [block({ type: 'image', text: 'Fig. 1.5 Single-pixel camera', assetPath: 'sha256/ab' })],
      next: null,
    })!
    expect(text).toContain('[图] Fig. 1.5 Single-pixel camera · assetRef=sha256/ab')
  })

  it('inlines figures by default without a second-viewer hint, and supports path-only output', async () => {
    const file = join(tmpdir(), 'lr-figure-test.jpeg')
    await writeFile(file, Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0xff, 0xd9]))
    const data = {
      assetRef: 'sha256/ab',
      file,
      mediaType: 'image/jpeg',
      size: 6,
      page: 9,
      caption: 'Fig. 1.5 Single-pixel camera',
      inline: false,
    }

    const plain = await renderToolContent('reader_get_figure', data)
    expect(plain).toHaveLength(1)
    expect(plain![0].type).toBe('text')
    const text = (plain![0] as any).text as string
    expect(text).toContain('[图] Fig. 1.5 Single-pixel camera · p.9')
    expect(text).toContain(`file=${file}`)
    expect(text).toContain('image/jpeg')
    expect(text).toContain('view_image')

    for (const value of [undefined, true]) {
      const input = { ...data, inline: value }
      const inline = await renderToolContent('reader_get_figure', input)
      expect(inline![0]).toEqual({ type: 'image', mimeType: 'image/jpeg', data: '/9j/4P/Z' })
      const inlineText = (inline![1] as any).text as string
      expect(inlineText).toContain('图像内容已随本次结果返回')
      expect(inlineText).not.toMatch(/view_image|用 .*read.*打开/)
      expect(renderToolText('reader_get_figure', input)).toBe(inlineText)
    }
  })

  it.each([undefined, true])('refuses an oversized figure with inline=%s and explains the opt-out', async (inline) => {
    await expect(
      renderToolContent('reader_get_figure', {
        assetRef: 'sha256/ab',
        file: '/nonexistent',
        mediaType: 'image/jpeg',
        size: 2 * 1024 * 1024,
        page: 1,
        caption: '',
        inline,
      }),
    ).rejects.toThrow(/1 MB.*inline=false/)
  })
})
