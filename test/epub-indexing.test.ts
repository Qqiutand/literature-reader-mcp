import { afterEach, describe, expect, it } from 'vitest'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fixture, ingest, zip } from './helpers.ts'
import { archiveLimits, ImportQueue } from '../src/importer.ts'
import { normalizeEpub, decodeEntities } from '../src/vendor/dsh/study/epub.ts'
import { Store } from '../src/store.ts'
import { invoke } from '../src/mcp.ts'
import { renderToolText } from '../src/mcp-text.ts'
import { canonicalizeBlockDrafts } from '../src/vendor/dsh/extraction/canonicalizer.ts'
import { renderToStaticMarkup } from 'react-dom/server'
import { createElement } from 'react'
import { empty } from '../web/api.ts'
import { ImportDialog } from '../web/Library.tsx'
import { FolderMultiSelect } from '../web/DocumentFolders.tsx'
import { KeyEditor } from '../web/Management.tsx'
import { SetGrantPicker, SetMultiSelect } from '../web/SetFolders.tsx'

const opened: Store[] = []
afterEach(() => {
  opened.splice(0).forEach((s) => s.close())
})

const PNG_1X1 = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
  'hex',
)

describe('EPUB hierarchical TOC, anchor mapping, and academic parsing', () => {
  it('preserves EPUB 3 nested nav.xhtml hierarchy, #fragment anchors, figure captions, MathML alttext, and entities', async () => {
    const { store, files, root } = await fixture()
    opened.push(store)

    const bytes = await zip({
      mimetype: 'application/epub+zip',
      'META-INF/container.xml':
        '<?xml version="1.0"?><container><rootfiles><rootfile full-path="OEBPS/package.opf"/></rootfiles></container>',
      'OEBPS/package.opf': `<?xml version="1.0"?>
        <package version="3.0" xmlns="http://www.idpf.org/2007/opf">
          <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
            <dc:title>Signal &amp; &alpha;-Recovery &mdash; Foundations</dc:title>
            <dc:creator>Ada Lovelace</dc:creator>
          </metadata>
          <manifest>
            <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
            <item id="ch1" href="text/ch1.xhtml" media-type="application/xhtml+xml"/>
            <item id="ch2" href="text/ch2.xhtml" media-type="application/xhtml+xml"/>
            <item id="fig1" href="images/fig1.png" media-type="image/png"/>
          </manifest>
          <spine>
            <itemref idref="ch1"/>
            <itemref idref="ch2"/>
          </spine>
        </package>`,
      'OEBPS/nav.xhtml': `<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">
        <body>
          <nav epub:type="toc">
            <ol>
              <li>
                <a href="text/ch1.xhtml#part1">第一篇 基础理论</a>
                <ol>
                  <li><a href="text/ch1.xhtml#sec1-1">1.1 线性空间与范数</a></li>
                  <li><a href="text/ch1.xhtml#sec1-2">1.2 凸优化对偶</a></li>
                </ol>
              </li>
              <li>
                <a href="text/ch2.xhtml">第二章 数值实验</a>
              </li>
            </ol>
          </nav>
        </body>
      </html>`,
      'OEBPS/text/ch1.xhtml': `<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">
        <body>
          <span epub:type="pagebreak" title="15"></span>
          <h1 id="part1">第一篇 基础理论</h1>
          <p>引言段落：介绍赋范线性空间的核心思想。</p>
          <h2 id="sec1-1">1.1 线性空间与范数</h2>
          <p>当线性算子满足有界性条件时，凸规划可稳定求解。</p>
          <math alttext="\\min \\|x\\|_1 \\text{ s.t. } Ax = y"><mrow><mi>A</mi><mi>x</mi><mo>=</mo><mi>y</mi></mrow></math>
          <h2 id="sec1-2">1.2 凸优化对偶</h2>
          <p>拉格朗日对偶函数给出了原问题的紧下界。</p>
          <figure id="fig-1">
            <img src="../images/fig1.png" alt="raw alt"/>
            <figcaption>图 1.1：对偶几何与超平面分离示意图</figcaption>
          </figure>
        </body>
      </html>`,
      'OEBPS/text/ch2.xhtml': `<html xmlns="http://www.w3.org/1999/xhtml">
        <body>
          <h2>第二章 数值实验</h2>
          <p>实验对比了梯度下降法与近端算子法的收敛曲线。</p>
        </body>
      </html>`,
      'OEBPS/images/fig1.png': PNG_1X1,
    })

    const epubPath = join(root, 'academic.epub')
    await writeFile(epubPath, bytes)
    const normalized = await normalizeEpub(epubPath, archiveLimits, (b) => files.asset(b))

    // Entity decoding in OPF metadata
    expect(normalized.title).toBe('Signal & α-Recovery — Foundations')
    expect(decodeEntities('x &le; &alpha; &times; y')).toBe('x ≤ α × y')

    // Hierarchical TOC preserved with real depths, distinct startOrdinals, hrefs, and printPage
    expect(normalized.outline.map((o) => ({ title: o.title, depth: o.depth, href: o.href }))).toEqual([
      { title: '第一篇 基础理论', depth: 1, href: 'text/ch1.xhtml#part1' },
      { title: '1.1 线性空间与范数', depth: 2, href: 'text/ch1.xhtml#sec1-1' },
      { title: '1.2 凸优化对偶', depth: 2, href: 'text/ch1.xhtml#sec1-2' },
      { title: '第二章 数值实验', depth: 1, href: 'text/ch2.xhtml' },
    ])
    expect(normalized.outline[0]!.printPage).toBe('15')
    expect(normalized.outline[1]!.startOrdinal).toBeLessThan(normalized.outline[2]!.startOrdinal)
    expect(normalized.outline[1]!.endOrdinal).toBe(normalized.outline[2]!.startOrdinal)

    // Blocks carry nested headingPath from TOC
    const sec11Para = normalized.blocks.find((b) => b.text.includes('有界性条件'))!
    expect(sec11Para.headingPath).toEqual(['第一篇 基础理论', '1.1 线性空间与范数'])

    // MathML alttext preserved
    const eqBlock = normalized.blocks.find((b) => b.type === 'equation')!
    expect(eqBlock.text).toBe('\\min \\|x\\|_1 \\text{ s.t. } Ax = y')

    // <figure> + <figcaption> bound onto single image block (not duplicated)
    const imgBlocks = normalized.blocks.filter((b) => b.type === 'image')
    expect(imgBlocks).toHaveLength(1)
    expect(imgBlocks[0]!.text).toBe('图 1.1：对偶几何与超平面分离示意图')
    expect(imgBlocks[0]!.assetPath).toMatch(/^sha256\/[a-f0-9]{64}$/)
  })

  it('parses EPUB 2 nested toc.ncx navPoints and pageList accurately', async () => {
    const { store, files, root } = await fixture()
    opened.push(store)

    const bytes = await zip({
      mimetype: 'application/epub+zip',
      'META-INF/container.xml':
        '<?xml version="1.0"?><container><rootfiles><rootfile full-path="book.opf"/></rootfiles></container>',
      'book.opf': `<?xml version="1.0"?>
        <package version="2.0" xmlns="http://www.idpf.org/2007/opf">
          <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
            <dc:title>NCX Book</dc:title>
          </metadata>
          <manifest>
            <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>
            <item id="c1" href="c1.xhtml" media-type="application/xhtml+xml"/>
          </manifest>
          <spine toc="ncx">
            <itemref idref="c1"/>
          </spine>
        </package>`,
      'toc.ncx': `<?xml version="1.0"?>
        <ncx xmlns="http://www.daisy.org/z3986/2005/ncx/">
          <navMap>
            <navPoint id="np1" playOrder="1">
              <navLabel><text>Chapter 1</text></navLabel>
              <content src="c1.xhtml#c1"/>
              <navPoint id="np2" playOrder="2">
                <navLabel><text>Section 1.1</text></navLabel>
                <content src="c1.xhtml#s11"/>
              </navPoint>
            </navPoint>
          </navMap>
          <pageList>
            <pageTarget id="p42" type="normal">
              <navLabel><text>42</text></navLabel>
              <content src="c1.xhtml#pg42"/>
            </pageTarget>
          </pageList>
        </ncx>`,
      'c1.xhtml': `<html xmlns="http://www.w3.org/1999/xhtml">
        <body>
          <h1 id="c1">Chapter 1</h1>
          <p>Intro text.</p>
          <a id="pg42"></a>
          <h2 id="s11">Section 1.1</h2>
          <p>Body on print page 42.</p>
        </body>
      </html>`,
    })

    const epubPath = join(root, 'ncx.epub')
    await writeFile(epubPath, bytes)
    const normalized = await normalizeEpub(epubPath, archiveLimits, (b) => files.asset(b))

    expect(normalized.outline.map((o) => ({ title: o.title, depth: o.depth, printPage: o.printPage }))).toEqual([
      { title: 'Chapter 1', depth: 1, printPage: undefined },
      { title: 'Section 1.1', depth: 2, printPage: '42' },
    ])
    expect(normalized.outline[0]!.startOrdinal).toBeLessThan(normalized.outline[1]!.startOrdinal)
  })
})

describe('FTS5 Chinese search, heading weighting, section read, and EPUB reindex', () => {
  it('finds Chinese words, substrings, and heading-only terms, and supports endOrdinal section reads', async () => {
    const { store, files } = await fixture()
    opened.push(store)

    const bytes = await zip({
      mimetype: 'application/epub+zip',
      'META-INF/container.xml':
        '<?xml version="1.0"?><container><rootfiles><rootfile full-path="OEBPS/book.opf"/></rootfiles></container>',
      'OEBPS/book.opf': `<?xml version="1.0"?>
        <package version="3.0" xmlns="http://www.idpf.org/2007/opf">
          <metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>概率与随机过程</dc:title></metadata>
          <manifest>
            <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
            <item id="ch1" href="ch1.xhtml" media-type="application/xhtml+xml"/>
          </manifest>
          <spine><itemref idref="ch1"/></spine>
        </package>`,
      'OEBPS/nav.xhtml': `<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">
        <body><nav epub:type="toc"><ol>
          <li><a href="ch1.xhtml#s1">第一讲 测度论基础</a></li>
          <li><a href="ch1.xhtml#s2">第二讲 马尔可夫链理论</a></li>
        </ol></nav></body>
      </html>`,
      'OEBPS/ch1.xhtml': `<html xmlns="http://www.w3.org/1999/xhtml">
        <body>
          <h1 id="s1">第一讲 测度论基础</h1>
          <p>随机变量本质上是可测函数，概率论以此建立严格公理体系。</p>
          <h1 id="s2">第二讲 马尔可夫链理论</h1>
          <p>无后效性假设使离散时间随机过程的平稳分布易于分析。</p>
        </body>
      </html>`,
    })

    const doc = await ingest(store, files, bytes, 'prob.epub')
    const queue = new ImportQueue(store, files)
    const reindexed = await queue.reindexEpub(doc.id)
    expect(reindexed.state).toBe('ready')

    const set = store.saveSet(null, 'Study', [doc.id])
    const key = store.saveKey(null, 'Reader', ['read'], [set.id])

    // Chinese substring search ("概率" inside "概率论")
    const r1 = invoke(store, key.id, 'reader_search_passages', { setRef: set.id, query: '概率' }, 'x') as any
    expect(r1.results.length).toBeGreaterThan(0)
    expect(r1.results[0].text).toContain('概率论')

    // Heading-weighted search: "马尔可夫链" in headingPath matches the body paragraph under it
    const r2 = invoke(store, key.id, 'reader_search_passages', { setRef: set.id, query: '马尔可夫链' }, 'x') as any
    expect(r2.results.length).toBeGreaterThan(0)

    // Outline rendering for EPUB shows ch.N and endOrdinal
    const outlineRes = invoke(
      store,
      key.id,
      'reader_get_outline',
      { setRef: set.id, documentRef: doc.id },
      'x',
    ) as any
    const outlineRendered = renderToolText('reader_get_outline', outlineRes)!
    expect(outlineRendered).toContain('ch.1 第一讲 测度论基础')
    expect(outlineRendered).toContain('endOrdinal=')

    // Section-bounded read via endOrdinal stops cleanly before section 2
    const firstSection = outlineRes.outline.items[0]
    const passage = invoke(
      store,
      key.id,
      'reader_read_passage',
      {
        setRef: set.id,
        documentRef: doc.id,
        startOrdinal: firstSection.startOrdinal,
        endOrdinal: firstSection.endOrdinal,
      },
      'x',
    ) as any
    expect(passage.next).toBeNull()
    expect(passage.blocks.some((b: any) => b.text.includes('可测函数'))).toBe(true)
    expect(passage.blocks.some((b: any) => b.text.includes('奈奎斯特'))).toBe(false)

    // EPUB passage text uses [ch.1] instead of [p.1]
    const passageRendered = renderToolText('reader_read_passage', passage)!
    expect(passageRendered).toContain('[ch.1]')
    expect(passageRendered).not.toContain('[p.1]')
  })

  it('migrates legacy v1 FTS5 table automatically on Store startup', async () => {
    const { root, store } = await fixture()
    const doc = store.addDocument({
      filename: 'legacy.epub',
      format: 'epub',
      hash: 'a'.repeat(64),
      folderId: null,
      setIds: [],
    }).document
    store.publish(
      doc.id,
      canonicalizeBlockDrafts([
        { type: 'title', page: 1, providerPageIndex: 0, text: '第一章 信息论', headingLevel: 1 },
        { type: 'paragraph', page: 1, providerPageIndex: 0, text: '香农熵衡量离散随机变量的不确定性。' },
      ]),
    )
    // Simulate an older database with v1 FTS schema (3 columns, unsegmented Chinese)
    store.db.exec(
      'DROP TABLE chunks_fts; CREATE VIRTUAL TABLE chunks_fts USING fts5(document_id UNINDEXED, ordinal UNINDEXED, text);',
    )
    store.setSetting('fts-schema-version', 1)
    store.close()

    const reopened = new Store(root)
    opened.push(reopened)
    expect(reopened.setting('fts-schema-version', 0)).toBe(2)
    const found = reopened.search([doc.id], '不确定性')
    expect(found.results).toHaveLength(1)
    expect(found.results[0]!.text).toContain('香农熵')
  })

  it('supports documentRefs and folderRef (with subfolder toggle) filters while enforcing authorization', async () => {
    const { store } = await fixture()
    opened.push(store)

    const parentFolder = store.createFolder('数学', null)
    const childFolder = store.createFolder('概率统计', parentFolder.id)
    const otherFolder = store.createFolder('物理', null)
    const privateFolder = store.createFolder('私有未授权', null)

    const makeDoc = (name: string, text: string, folderId: string) => {
      const d = store.addDocument({
        filename: name + '.pdf',
        format: 'pdf',
        hash: name.padEnd(64, '0').slice(0, 64),
        folderId,
        setIds: [],
      }).document
      store.publish(
        d.id,
        canonicalizeBlockDrafts([{ type: 'paragraph', page: 1, providerPageIndex: 0, text }]),
      )
      return store.document(d.id)
    }

    const dParent = makeDoc('a1', '拉格朗日对偶在凸分析中的经典形式。', parentFolder.id)
    const dChild = makeDoc('b2', '拉格朗日对偶用于推导高斯测度的极大似然界。', childFolder.id)
    const dOther = makeDoc('c3', '拉格朗日对偶与哈密顿力学的变分原理。', otherFolder.id)
    const dPrivate = makeDoc('d4', '拉格朗日对偶机密文档。', privateFolder.id)

    const set = store.saveSet(null, 'PublicSet', [dParent.id, dChild.id, dOther.id])
    const key = store.saveKey(null, 'ReaderOnly', ['read'], [set.id])

    // Filter by documentRefs
    const byDoc = invoke(
      store,
      key.id,
      'reader_search_passages',
      { setRef: set.id, query: '拉格朗日对偶', documentRefs: [dOther.id] },
      'x',
    ) as any
    expect(byDoc.results.map((r: any) => r.documentRef)).toEqual([dOther.id])

    // Reject unauthorized documentRef outside set
    expect(() =>
      invoke(
        store,
        key.id,
        'reader_search_passages',
        { setRef: set.id, query: '拉格朗日对偶', documentRefs: [dPrivate.id] },
        'x',
      ),
    ).toThrow('授权范围')

    // Filter by folderRef (default includeSubfolders=true)
    const withSub = invoke(
      store,
      key.id,
      'reader_search_passages',
      { setRef: set.id, query: '拉格朗日对偶', folderRef: parentFolder.id },
      'x',
    ) as any
    expect(withSub.results.map((r: any) => r.documentRef).sort()).toEqual([dParent.id, dChild.id].sort())

    // Filter by folderRef with includeSubfolders=false
    const directOnly = invoke(
      store,
      key.id,
      'reader_search_passages',
      { setRef: set.id, query: '拉格朗日对偶', folderRef: parentFolder.id, includeSubfolders: false },
      'x',
    ) as any
    expect(directOnly.results.map((r: any) => r.documentRef)).toEqual([dParent.id])

    // Reject unauthorized folderRef
    expect(() =>
      invoke(
        store,
        key.id,
        'reader_search_passages',
        { setRef: set.id, query: '拉格朗日对偶', folderRef: privateFolder.id },
        'x',
      ),
    ).toThrow('授权范围')
  })

  it('ranks AND (all-term) hits ahead of OR (partial) hits without duplicates, and centers snippets around late hits', async () => {
    const { store } = await fixture()
    opened.push(store)

    const d = store.addDocument({
      filename: 'ranking.pdf',
      format: 'pdf',
      hash: 'e'.repeat(64),
      folderId: null,
      setIds: [],
    }).document
    const longPrefix = '背景铺垫内容。'.repeat(220) // > 1500 chars
    const longSuffix = '后续补充说明。'.repeat(120)
    store.publish(
      d.id,
      canonicalizeBlockDrafts([
        // Block 0: repeats "压缩" many times, but does NOT contain "对偶"
        { type: 'paragraph', page: 1, providerPageIndex: 0, text: '压缩 压缩 压缩 压缩 压缩 压缩 稀疏恢复。' },
        // Block 1: contains BOTH "压缩" and "对偶" once
        { type: 'paragraph', page: 2, providerPageIndex: 1, text: '利用对偶证书分析压缩恢复条件。' },
        // Block 2: long paragraph where target phrase appears past char 1500
        {
          type: 'paragraph',
          page: 3,
          providerPageIndex: 2,
          text: `${longPrefix}受限等距常数决定恢复稳定性。${longSuffix}`,
        },
      ]),
    )

    // AND priority over OR + zero duplicates
    const ranked = store.search([d.id], '压缩 对偶', 10, 0)
    expect(ranked.results.map((r) => r.startOrdinal)).toEqual([1, 0])

    // Pagination across tier boundary has no duplicates
    const page1 = store.search([d.id], '压缩 对偶', 1, 0)
    const page2 = store.search([d.id], '压缩 对偶', 1, 1)
    expect(page1.results.map((r) => r.startOrdinal)).toEqual([1])
    expect(page1.nextOffset).toBe(1)
    expect(page2.results.map((r) => r.startOrdinal)).toEqual([0])
    expect(page2.nextOffset).toBeNull()

    // Centered snippet for a hit past char 1500
    const deep = store.search([d.id], '受限等距常数', 5, 0)
    expect(deep.results).toHaveLength(1)
    expect(deep.results[0]!.snippetTruncated).toBe(true)
    expect(deep.results[0]!.text.startsWith('…')).toBe(true)
    expect(deep.results[0]!.text).toContain('受限等距常数决定恢复稳定性')
    expect(deep.results[0]!.adjacentEquations).toBeUndefined()

    // Adjacent equation blocks are attached automatically without crossing non-equation blocks
    const mathDoc = store.addDocument({
      filename: 'conic.pdf',
      format: 'pdf',
      hash: 'f'.repeat(64),
      folderId: null,
      setIds: [],
    }).document
    const hugeEq = 'x_1 + '.repeat(200)
    store.publish(
      mathDoc.id,
      canonicalizeBlockDrafts([
        { type: 'equation', page: 1, providerPageIndex: 0, text: 'E_0 = \\text{distant before}' },
        { type: 'paragraph', page: 1, providerPageIndex: 0, text: 'Unrelated intro paragraph.' },
        { type: 'equation', page: 1, providerPageIndex: 0, text: 'y = A x' },
        { type: 'paragraph', page: 1, providerPageIndex: 0, text: 'By the conic descent theorem, we obtain:' },
        { type: 'equation', page: 1, providerPageIndex: 0, text: '\\mathcal{D}(f, x) = \\mathrm{cone}\\{z : f(x+z) \\le f(x)\\}' },
        { type: 'equation', page: 2, providerPageIndex: 1, text: hugeEq },
        { type: 'equation', page: 2, providerPageIndex: 1, text: 'E_3 = \\text{beyond cap}' },
        { type: 'paragraph', page: 2, providerPageIndex: 1, text: 'Trailing remarks.' },
        { type: 'equation', page: 2, providerPageIndex: 1, text: 'E_4 = \\text{distant after}' },
      ]),
    )
    const mathHit = store.search([mathDoc.id], 'conic descent theorem', 5, 0)
    expect(mathHit.results).toHaveLength(1)
    const hit = mathHit.results[0] as any
    expect(hit.startOrdinal).toBe(3)
    expect(hit.adjacentEquations).toHaveLength(3)
    expect(hit.adjacentEquations[0]).toEqual({
      ordinal: 2,
      position: 'before',
      text: 'y = A x',
      truncated: false,
    })
    expect(hit.adjacentEquations[1]).toEqual({
      ordinal: 4,
      position: 'after',
      text: '\\mathcal{D}(f, x) = \\mathrm{cone}\\{z : f(x+z) \\le f(x)\\}',
      truncated: false,
    })
    expect(hit.adjacentEquations[2].ordinal).toBe(5)
    expect(hit.adjacentEquations[2].position).toBe('after')
    expect(hit.adjacentEquations[2].truncated).toBe(true)
    expect(hit.adjacentEquations[2].text.length).toBe(600)
  })

  it('renders streamlined ImportDialog, collapsible large FolderMultiSelect, and unified KeyEditor/SetGrantPicker', () => {
    // 20 folders: unselected subtrees collapse by default, selected subtrees auto-expand
    const folders = Array.from({ length: 15 }, (_, i) => ({
      id: `folder_root_${i}`,
      name: `Root ${i}`,
      parent_id: null as string | null,
    }))
    folders.push(
      { id: 'folder_child_unselected', name: 'Hidden Child', parent_id: 'folder_root_0' },
      { id: 'folder_child_selected', name: 'Chosen Child', parent_id: 'folder_root_1' },
    )
    const folderHtml = renderToStaticMarkup(
      createElement(FolderMultiSelect, {
        folders,
        value: ['folder_child_selected'],
        onChange: () => {},
      }),
    )
    expect(folderHtml).not.toContain('Hidden Child')
    expect(folderHtml).toContain('Chosen Child')

    const setFolders = [
      { id: 'sf_math', name: '数学基础', parent_id: null },
      { id: 'sf_opt', name: '凸优化', parent_id: 'sf_math' },
    ]
    const sets = [
      { id: 'set_1', name: '线性代数导论', folder_id: 'sf_math', documentIds: ['doc_1', 'doc_2'] },
      { id: 'set_2', name: '凸分析精读', folder_id: 'sf_opt', documentIds: ['doc_2', 'doc_3'] },
      { id: 'set_root', name: '临时阅读单', folder_id: null, documentIds: ['doc_4'] },
    ]
    const uiState = {
      ...empty,
      documents: [{ id: 'doc_1' }, { id: 'doc_2' }, { id: 'doc_3' }, { id: 'doc_4' }],
      folders,
      setFolders,
      sets,
    }

    // Unified SetGrantPicker shows sets directly inside their folder and marks folder-inherited sets
    const grantHtml = renderToStaticMarkup(
      createElement(SetGrantPicker, {
        state: uiState,
        setIds: [],
        onSetIds: () => {},
        grants: [{ folderId: 'sf_math', recursive: true }],
        onGrants: () => {},
        allBooks: false,
        onAllBooks: () => {},
      }),
    )
    expect(grantHtml).toContain('线性代数导论')
    expect(grantHtml).toContain('凸分析精读')
    expect(grantHtml).toContain('随目录开放')
    expect(grantHtml).toContain('未归入目录的书单')

    // Wide two-column KeyEditor and tabbed ImportDialog render cleanly
    const keyEditorHtml = renderToStaticMarkup(
      createElement(KeyEditor, {
        state: uiState,
        onClose: () => {},
        refresh: () => {},
        notify: () => {},
      }),
    )
    expect(keyEditorHtml).toContain('只读精读')
    expect(keyEditorHtml).toContain('key-editor-grid')

    const importHtml = renderToStaticMarkup(
      createElement(ImportDialog, {
        state: uiState,
        onClose: () => {},
        onRefresh: () => {},
        notify: () => {},
      }),
    )
    expect(importHtml).toContain('拖拽 PDF／EPUB 到此处')
    expect(importHtml).toContain('从 Zotero 同步增量')
    expect(importHtml).toContain('加入分类')
    expect(importHtml).toContain('同时加入书单')
    expect(importHtml).toContain('导入时不询问加入书单／分类')
    expect(importHtml).toContain('folder-cascader')
    expect(importHtml).toContain('+ 新分类')

    const setSelectHtml = renderToStaticMarkup(
      createElement(SetMultiSelect, {
        setFolders,
        sets,
        value: [],
        onChange: () => {},
        onRefresh: () => {},
      }),
    )
    expect(setSelectHtml).toContain('+ 新书单')
    expect(setSelectHtml).toContain('+ 目录')
    expect(setSelectHtml).toContain('线性代数导论')
    expect(setSelectHtml).toContain('凸分析精读')
    expect(keyEditorHtml).toContain('+ 新书单')
  })
})
