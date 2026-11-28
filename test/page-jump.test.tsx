import { expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Library, Preview, readerHref } from '../web/Library.tsx'
import { SetsPage } from '../web/SetsPage.tsx'
import { KeysPage } from '../web/Management.tsx'
import { StructuredBlockBody } from '../web/StructuredBlock.tsx'
import { SearchModal } from '../web/SearchModal.tsx'
import { empty } from '../web/api.ts'
import { archiveLimits } from '../src/importer.ts'
import { normalizeArchive } from '../src/vendor/dsh/mineru/normalizer.ts'
import { normalizeEpub } from '../src/vendor/dsh/study/epub.ts'
import { fixture, zip } from './helpers.ts'

const state = { folders: [], sets: [], documents: [] } as any,
  view = (doc: any, props: Record<string, any> = {}) =>
    renderToStaticMarkup(
      <Preview doc={doc} state={state} refresh={() => {}} notify={() => {}} onClose={() => {}} {...props} />,
    )

it('offers a page box for PDFs and keeps it out of formats without pages', () => {
  const pdf = view({
    id: 'doc_pdf',
    title: 'Paged book',
    format: 'pdf',
    page_count: 634,
    state: 'ready',
    version: 1,
    folder_ids: [],
  })
  expect(pdf).toContain('跳转页码')
  expect(pdf).toContain('共 634 页')
  expect(pdf).toContain('<iframe')
  expect(pdf).toContain('#page=1')
  expect(pdf).toContain('新标签阅读')
  expect(pdf).toContain('href="/?doc=doc_pdf"')
  const epub = view({
    id: 'doc_epub',
    title: 'Paged? no',
    format: 'epub',
    state: 'ready',
    version: 1,
    folder_ids: [],
  })
  expect(epub).not.toContain('跳转页码')
})

it('supports standalone full-screen reading with initial page, tab, and ordinal links', () => {
  expect(readerHref('doc_1')).toBe('/?doc=doc_1')
  expect(readerHref('doc_1', 'structured', 12)).toBe('/?doc=doc_1&tab=structured&page=12')
  expect(readerHref('doc_1', 'original', 599, 8195)).toBe('/?doc=doc_1&page=599&ordinal=8195')
  const standalone = view(
    {
      id: 'doc_pdf',
      title: 'Optics',
      format: 'pdf',
      page_count: 728,
      state: 'ready',
      version: 1,
      folder_ids: [],
    },
    { standalone: true, initialPage: 42, initialOrdinal: 128, onOpenSearch: () => {} },
  )
  expect(standalone).toContain('返回文献库')
  expect(standalone).toContain('#page=42')
  expect(standalone).toContain('⌕ 检索')
  expect(standalone).not.toContain('收起预览')
})

it('renders Swiss editorial book spines, booklist slipcases, and keys scope/permissions', () => {
  const sampleState = {
    ...empty,
    folders: [{ id: 'f_math', name: '数学基础', parent_id: null }],
    setFolders: [{ id: 'sf_topic', name: '课程阅读', parent_id: null }],
    documents: [
      {
        id: 'doc_book',
        title: 'Linear Algebra Done Right',
        authors: 'Sheldon Axler',
        format: 'pdf',
        page_count: 340,
        state: 'ready',
        version: 1,
        folder_ids: ['f_math'],
      },
      {
        id: 'doc_paper',
        title: 'Attention Is All You Need',
        authors: 'Ashish Vaswani et al.',
        format: 'pdf',
        page_count: 15,
        state: 'ready',
        version: 1,
        folder_ids: ['f_math'],
      },
    ],
    sets: [
      {
        id: 'set_alg',
        name: '线性代数精读',
        folder_id: 'sf_topic',
        documentIds: ['doc_book', 'doc_paper'],
      },
    ],
    keys: [
      {
        id: 'key_1',
        name: '春季课程阅读',
        permissions: ['read'],
        setIds: ['set_alg'],
        effectiveSetIds: ['set_alg'],
        folderGrants: [],
        allBooks: false,
      },
    ],
  }

  const libraryHtml = renderToStaticMarkup(
    <Library
      state={sampleState}
      filter={{ kind: 'set', id: 'set_alg' }}
      refresh={() => {}}
      notify={() => {}}
      openImport={() => {}}
      onOpenSets={() => {}}
      onEditSet={() => {}}
      onOpenKeys={() => {}}
    />,
  )
  expect(libraryHtml).toContain('book-spine cloth')
  expect(libraryHtml).toContain('book-spine paper')
  expect(libraryHtml).toContain('授权密钥：春季课程阅读')
  expect(libraryHtml).toContain('← 全部书单')

  const setsHtml = renderToStaticMarkup(
    <SetsPage
      state={sampleState}
      hideSidebar
      edit={() => {}}
      open={() => {}}
      onNew={() => {}}
      refresh={() => {}}
      notify={() => {}}
      onOpenKeys={() => {}}
    />,
  )
  expect(setsHtml).toContain('2本')
  expect(setsHtml).toContain('Linear Algebra Done Right')
  expect(setsHtml).toContain('春季课程阅读（密钥）')

  const keysHtml = renderToStaticMarkup(
    <KeysPage state={sampleState} refresh={() => {}} notify={() => {}} openSet={() => {}} />,
  )
  expect(keysHtml).toContain('春季课程阅读')
  expect(keysHtml).toContain('线性代数精读')
  expect(keysHtml).toContain('只读')
  expect(keysHtml).not.toContain('>可用<')

  const searchHtml = renderToStaticMarkup(
    <SearchModal state={sampleState} onClose={() => {}} onJump={() => {}} />,
  )
  expect(searchHtml).toContain('全库正文检索')
  expect(searchHtml).toContain('全库文献 (2 部)')
  expect(searchHtml).toContain('书单：线性代数精读 (2)')
})

it('renders lightweight KaTeX with raw LaTeX copy attributes, raw-mode fallback, and standalone eye-care tones', () => {
  const inlineHtml = renderToStaticMarkup(
    <StructuredBlockBody
      block={{ type: 'paragraph', text: '能量关系满足 $E = mc^2$，且保持原文可复制。' }}
      renderMath={true}
    />,
  )
  expect(inlineHtml).toContain('class="katex"')
  expect(inlineHtml).toContain('data-raw-tex="$E = mc^2$"')

  const eqHtml = renderToStaticMarkup(
    <StructuredBlockBody
      block={{ type: 'equation', text: '\\nabla \\times \\mathbf{E} = -\\frac{\\partial \\mathbf{B}}{\\partial t}' }}
      renderMath={true}
    />,
  )
  expect(eqHtml).toContain('rendered-equation')
  expect(eqHtml).toContain(
    'data-raw-tex="$$\\nabla \\times \\mathbf{E} = -\\frac{\\partial \\mathbf{B}}{\\partial t}$$"',
  )

  const rawModeHtml = renderToStaticMarkup(
    <StructuredBlockBody
      block={{ type: 'equation', text: 'x^2 + y^2 = r^2' }}
      renderMath={false}
    />,
  )
  expect(rawModeHtml).toContain('class="raw-equation"')
  expect(rawModeHtml).not.toContain('class="katex"')

  const standaloneStructured = view(
    {
      id: 'doc_pdf',
      title: 'Optics',
      format: 'pdf',
      page_count: 728,
      state: 'ready',
      version: 1,
      folder_ids: [],
    },
    { standalone: true, initialTab: 'structured' },
  )
  expect(standaloneStructured).toContain('公式：排版')
  expect(standaloneStructured).toContain('reader-tone-switch')
  expect(standaloneStructured).toContain('白纸')
  expect(standaloneStructured).toContain('暖纸')
  expect(standaloneStructured).toContain('暗色')
  expect(standaloneStructured).toContain('tone-white')
})

it('renders bare LaTeX inline formulas in legacy blocks while keeping prose, URLs, and identifiers intact', () => {
  const marchenko = renderToStaticMarkup(
    <StructuredBlockBody
      block={{ type: 'paragraph', text: '(1 - \\sqrt{y})^2, b(y) = (1 + \\sqrt{y})^2.' }}
      renderMath={true}
    />,
  )
  expect((marchenko.match(/class="katex-inline-host"/g) ?? []).length).toBe(2)
  expect(marchenko).toContain('data-raw-tex="$(1 - \\sqrt{y})^2$"')
  expect(marchenko).toContain('data-raw-tex="$b(y) = (1 + \\sqrt{y})^2$"')

  const fnA = renderToStaticMarkup(
    <StructuredBlockBody
      block={{ type: 'paragraph', text: 'a(y) = (1 - \\sqrt{y})^2 and where a = (1 - \\sqrt{y})^2.' }}
      renderMath={true}
    />,
  )
  expect((fnA.match(/class="katex-inline-host"/g) ?? []).length).toBe(2)
  expect(fnA).toContain('data-raw-tex="$a(y) = (1 - \\sqrt{y})^2$"')
  expect(fnA).toContain('data-raw-tex="$a = (1 - \\sqrt{y})^2$"')

  const articleA = renderToStaticMarkup(
    <StructuredBlockBody
      block={{ type: 'paragraph', text: 'For a function \\theta\\colon[0,1]^{d}\\to R , set' }}
      renderMath={true}
    />,
  )
  expect((articleA.match(/class="katex-inline-host"/g) ?? []).length).toBe(1)
  expect(articleA).toContain('data-raw-tex="$\\theta\\colon[0,1]^{d}\\to R$"')
  expect(articleA).toContain('For a function ')

  const copula = renderToStaticMarkup(
    <StructuredBlockBody
      block={{
        type: 'paragraph',
        text: 'Then \\hat{C}_{n}\\theta is an estimator of \\eta_{0}f_{\\theta,\\eta} , which is equal to C_{0}\\theta = \\int \\theta dC_{0} , if \\eta_{0} has continuous marginals, as \\left(\\eta_{0,1}(X_{1}),\\ldots,\\eta_{0,d}(X_{d})\\right) is distributed according to C_{0} in that case.',
      }}
      renderMath={true}
    />,
  )
  expect((copula.match(/class="katex-inline-host"/g) ?? []).length).toBe(6)
  expect(copula).toContain('data-raw-tex="$\\hat{C}_{n}\\theta$"')
  expect(copula).toContain('data-raw-tex="$\\eta_{0}f_{\\theta,\\eta}$"')
  expect(copula).toContain('data-raw-tex="$C_{0}\\theta = \\int \\theta dC_{0}$"')
  expect(copula).toContain('data-raw-tex="$\\left(\\eta_{0,1}(X_{1}),\\ldots,\\eta_{0,d}(X_{d})\\right)$"')

  const spacedDollar = renderToStaticMarkup(
    <StructuredBlockBody block={{ type: 'paragraph', text: 'Bounds $ (1 - \\sqrt{y})^2 $ hold.' }} renderMath={true} />,
  )
  expect(spacedDollar).toContain('class="katex-inline-host"')

  const titleMath = renderToStaticMarkup(
    <StructuredBlockBody block={{ type: 'title', text: '1.2 Convergence of \\hat{C}_{n}' }} renderMath={true} />,
  )
  expect(titleMath).toContain('<h3>')
  expect(titleMath).toContain('class="katex-inline-host"')

  const nonMath = renderToStaticMarkup(
    <StructuredBlockBody
      block={{
        type: 'paragraph',
        text: 'Section 3.10.5.4, content_list_v2.json, https://example.com/a_b?x=1^2, C:\\Users\\alice, $10 and $20.',
      }}
      renderMath={true}
    />,
  )
  expect(nonMath).not.toContain('class="katex')
})

it('preserves $...$ inline math delimiters during MinerU v2 and EPUB normalization', async () => {
  const { root, store, files } = await fixture()
  try {
    const mineruZip = join(root, 'mineru-inline.zip')
    await writeFile(
      mineruZip,
      await zip({
        'doc_content_list_v2.json': JSON.stringify([
          [
            {
              type: 'paragraph',
              content: {
                paragraph_content: [
                  { type: 'text', content: 'Edges' },
                  { type: 'equation_inline', content: '(1 - \\sqrt{y})^2' },
                  { type: 'text', content: ', ' },
                  { type: 'equation_inline', content: 'b(y) = (1 + \\sqrt{y})^2' },
                  { type: 'text', content: '.' },
                ],
              },
            },
          ],
        ]),
      }),
    )
    const normalizedPdf = await normalizeArchive(mineruZip, archiveLimits, (b) => files.asset(b))
    expect(normalizedPdf.blocks[0]!.text).toBe('Edges $(1 - \\sqrt{y})^2$, $b(y) = (1 + \\sqrt{y})^2$.')

    const epubPath = join(root, 'inline-math.epub')
    await writeFile(
      epubPath,
      await zip({
        mimetype: 'application/epub+zip',
        'META-INF/container.xml':
          '<?xml version="1.0"?><container><rootfiles><rootfile full-path="book.opf"/></rootfiles></container>',
        'book.opf': `<?xml version="1.0"?>
          <package version="3.0" xmlns="http://www.idpf.org/2007/opf">
            <metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Math EPUB</dc:title></metadata>
            <manifest><item id="c1" href="c1.xhtml" media-type="application/xhtml+xml"/></manifest>
            <spine><itemref idref="c1"/></spine>
          </package>`,
        'c1.xhtml': `<html xmlns="http://www.w3.org/1999/xhtml">
          <body><p>Formula <math alttext="\\alpha + \\beta"><mi>a</mi></math> end.</p></body>
        </html>`,
      }),
    )
    const normalizedEpub = await normalizeEpub(epubPath, archiveLimits, (b) => files.asset(b))
    expect(normalizedEpub.blocks.some((b) => b.text.includes('$\\alpha + \\beta$'))).toBe(true)
  } finally {
    store.close()
    await rm(root, { recursive: true, force: true })
  }
})
