/**
 * Generates sanitized UI showcase screenshots into `docs/screenshots/` from a
 * temporary synthetic library. Never reads any user library, real documents,
 * or real secrets.
 */
import { createHash } from 'node:crypto'
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib'
import { ZipFile } from 'yazl'
import { createApp } from '../src/server.ts'
import { proposeManagement } from '../src/management-plans.ts'
import { canonicalizeBlockDrafts, type BlockDraft } from '../src/vendor/dsh/extraction/canonicalizer.ts'

const REPO_ROOT = resolve(import.meta.dirname, '..')
const SCREENSHOT_DIR = join(REPO_ROOT, 'docs', 'screenshots')
const DEMO_TOKEN = 'lr_demo_example_token_not_a_real_secret_0000'

type CoverStyle = 'swiss' | 'springer' | 'cambridge' | 'paper'

interface CoverSpec {
  style: CoverStyle
  titleLines: string[]
  subtitle?: string
  authors: string
  series: string
  edition: string
  bg: [number, number, number]
  accent: [number, number, number]
  fg?: [number, number, number]
}

async function makeStyledPdf(spec: CoverSpec): Promise<Buffer> {
  const pdf = await PDFDocument.create()
  const serif = await pdf.embedFont(StandardFonts.TimesRoman)
  const serifBold = await pdf.embedFont(StandardFonts.TimesRomanBold)
  const serifItalic = await pdf.embedFont(StandardFonts.TimesRomanItalic)
  const sansBold = await pdf.embedFont(StandardFonts.HelveticaBold)

  const width = 460
  const height = 650
  const cover = pdf.addPage([width, height])

  const bg = rgb(...spec.bg)
  const accent = rgb(...spec.accent)
  const fg = rgb(...(spec.fg ?? [0.97, 0.96, 0.94]))

  cover.drawRectangle({ x: 0, y: 0, width, height, color: bg })

  if (spec.style === 'paper') {
    cover.drawRectangle({ x: 0, y: height - 16, width, height: 16, color: accent })
    cover.drawText(spec.series.toUpperCase(), { x: 48, y: height - 56, size: 10, font: sansBold, color: accent })
    cover.drawLine({
      start: { x: 48, y: height - 68 },
      end: { x: width - 48, y: height - 68 },
      thickness: 1,
      color: rgb(0.75, 0.75, 0.72),
    })
    let y = height - 120
    for (const line of spec.titleLines) {
      cover.drawText(line, { x: 48, y, size: 25, font: serifBold, color: fg })
      y -= 32
    }
    cover.drawText(spec.authors, { x: 48, y: y - 14, size: 14, font: serifItalic, color: rgb(0.25, 0.25, 0.25) })
    y -= 60
    const abstractLines = [
      'Abstract — Suppose an unknown signal vector in high dimension is',
      'nearly sparse in a known orthonormal basis or redundant frame.',
      'We show that convex l1-minimization recovers the signal exactly',
      'from far fewer linear measurements than its ambient dimension,',
      'governed by the Gaussian width of the tangent descent cone.',
      '',
      '1. Introduction',
      'A central question in modern signal processing and high-dimensional',
      'statistics asks when underdetermined linear systems admit unique',
      'sparse solutions through tractable convex programs.',
    ]
    for (const l of abstractLines) {
      if (l) cover.drawText(l, { x: 48, y, size: 11, font: serif, color: rgb(0.22, 0.22, 0.22) })
      y -= 18
    }
  } else if (spec.style === 'springer') {
    // Classic Springer two-tone yellow top band + cobalt body
    cover.drawRectangle({ x: 0, y: height - 180, width, height: 180, color: accent })
    cover.drawText(spec.series.toUpperCase(), { x: 48, y: height - 52, size: 11, font: sansBold, color: rgb(0.1, 0.1, 0.12) })
    cover.drawText(spec.authors, { x: 48, y: height - 144, size: 16, font: serifBold, color: rgb(0.1, 0.1, 0.12) })

    let y = height - 245
    for (const line of spec.titleLines) {
      cover.drawText(line, { x: 48, y, size: 28, font: serifBold, color: fg })
      y -= 36
    }
    if (spec.subtitle) {
      cover.drawText(spec.subtitle, { x: 48, y: y - 10, size: 14, font: serifItalic, color: fg })
    }
    cover.drawLine({ start: { x: 48, y: 118 }, end: { x: width - 48, y: 118 }, thickness: 1, color: accent })
    cover.drawText(spec.edition, { x: 48, y: 74, size: 10, font: sansBold, color: accent })
  } else if (spec.style === 'cambridge') {
    // Classic editorial title band
    cover.drawRectangle({ x: 48, y: height - 320, width: width - 96, height: 210, color: accent })
    cover.drawText(spec.series.toUpperCase(), { x: 48, y: height - 74, size: 10, font: sansBold, color: fg })
    let y = height - 168
    for (const line of spec.titleLines) {
      cover.drawText(line, { x: 70, y, size: 26, font: serifBold, color: bg })
      y -= 34
    }
    if (spec.subtitle) {
      cover.drawText(spec.subtitle, { x: 70, y: y - 6, size: 13, font: serifItalic, color: bg })
    }
    cover.drawLine({ start: { x: 48, y: 140 }, end: { x: width - 48, y: 140 }, thickness: 1, color: accent })
    cover.drawText(spec.authors, { x: 48, y: 102, size: 15, font: serif, color: fg })
    cover.drawText(spec.edition, { x: 48, y: 70, size: 10, font: sansBold, color: accent })
  } else {
    // Swiss editorial cloth/print monograph cover
    cover.drawRectangle({ x: 0, y: 0, width: 24, height, color: accent })
    cover.drawRectangle({ x: 48, y: height - 92, width: width - 96, height: 2, color: accent })
    cover.drawText(spec.series.toUpperCase(), { x: 48, y: height - 74, size: 10, font: sansBold, color: fg })

    let y = height - 165
    for (const line of spec.titleLines) {
      cover.drawText(line, { x: 48, y, size: 26, font: serifBold, color: fg })
      y -= 34
    }
    if (spec.subtitle) {
      cover.drawText(spec.subtitle, { x: 48, y: y - 8, size: 14, font: serifItalic, color: fg })
    }

    cover.drawRectangle({ x: 48, y: 170, width: 112, height: 112, borderColor: accent, borderWidth: 1.5 })
    cover.drawLine({ start: { x: 48, y: 170 }, end: { x: 160, y: 282 }, thickness: 1, color: accent })
    cover.drawCircle({ x: 122, y: 206, size: 32, borderColor: fg, borderWidth: 1 })

    cover.drawLine({ start: { x: 48, y: 120 }, end: { x: width - 48, y: 120 }, thickness: 0.8, color: fg })
    cover.drawText(spec.authors, { x: 48, y: 94, size: 14, font: serif, color: fg })
    cover.drawText(spec.edition, { x: 48, y: 66, size: 10, font: sansBold, color: accent })
  }

  const p2 = pdf.addPage([width, height])
  p2.drawText(spec.titleLines.join(' '), { x: 54, y: height - 80, size: 16, font: serifBold, color: rgb(0.12, 0.12, 0.12) })
  p2.drawText('Synthetic preview page for Literature Reader MCP documentation.', {
    x: 54,
    y: height - 110,
    size: 11,
    font: serif,
    color: rgb(0.3, 0.3, 0.3),
  })
  return Buffer.from(await pdf.save())
}

async function makeCoverlessEpub(): Promise<Buffer> {
  const zip = new ZipFile()
  zip.addBuffer(Buffer.from('application/epub+zip'), 'mimetype')
  zip.addBuffer(
    Buffer.from(
      '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
    ),
    'META-INF/container.xml',
  )
  zip.addBuffer(
    Buffer.from(
      '<?xml version="1.0"?><package version="3.0" xmlns="http://www.idpf.org/2007/opf"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Information Theory, Inference, and Learning Algorithms</dc:title><dc:creator>David J. C. MacKay</dc:creator><dc:language>en</dc:language><dc:identifier id="id">demo-mackay</dc:identifier></metadata><manifest><item id="ch1" href="ch1.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="ch1"/></spine></package>',
    ),
    'OEBPS/book.opf',
  )
  zip.addBuffer(
    Buffer.from(
      '<html xmlns="http://www.w3.org/1999/xhtml"><head><title>Chapter 1</title></head><body><h1>1. Introduction to Information Theory</h1><p>Error-correcting codes, entropy, and Bayesian inference share common probabilistic foundations.</p></body></html>',
    ),
    'OEBPS/ch1.xhtml',
  )
  const chunks: Buffer[] = []
  const done = new Promise<Buffer>((resolveDone, rejectDone) => {
    zip.outputStream.on('data', (c: Buffer) => chunks.push(c))
    zip.outputStream.on('end', () => resolveDone(Buffer.concat(chunks)))
    zip.outputStream.on('error', rejectDone)
  })
  zip.end()
  return done
}

function findChromeBinary(): string {
  const candidates = [
    process.env.CHROME_BIN,
    '/home/qiutan/.cache/ms-playwright/chromium_headless_shell-1208/chrome-headless-shell-linux64/chrome-headless-shell',
    '/usr/bin/chromium',
    '/usr/bin/google-chrome-stable',
  ].filter((x): x is string => Boolean(x))
  for (const bin of candidates) {
    if (existsSync(bin)) return bin
  }
  throw new Error('No headless Chromium binary found on this machine.')
}

class CdpClient {
  private nextId = 1
  private pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>()
  constructor(private ws: WebSocket) {
    ws.addEventListener('message', (event) => {
      const msg = JSON.parse(String(event.data))
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve: res, reject: rej } = this.pending.get(msg.id)!
        this.pending.delete(msg.id)
        if (msg.error) rej(new Error(msg.error.message || JSON.stringify(msg.error)))
        else res(msg.result)
      }
    })
  }
  send(method: string, params: Record<string, unknown> = {}): Promise<any> {
    const id = this.nextId++
    return new Promise((res, rej) => {
      this.pending.set(id, { resolve: res, reject: rej })
      this.ws.send(JSON.stringify({ id, method, params }))
    })
  }
  async eval<T = unknown>(expression: string): Promise<T> {
    const res = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    })
    if (res.exceptionDetails) {
      throw new Error(res.exceptionDetails.text || JSON.stringify(res.exceptionDetails))
    }
    return res.result?.value as T
  }
  async waitUntil(predicateJs: string, timeoutMs = 15000, label = predicateJs): Promise<void> {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      if (await this.eval<boolean>(`Boolean(${predicateJs})`)) return
      await new Promise((r) => setTimeout(r, 80))
    }
    throw new Error(`Timed out waiting for: ${label}`)
  }
  async goto(url: string): Promise<void> {
    await this.send('Page.navigate', { url })
    await this.waitUntil('document.readyState === "complete"', 15000, `document load ${url}`)
  }
  async screenshot(path: string, clip?: { x: number; y: number; width: number; height: number; scale: number }): Promise<void> {
    const { data } = await this.send('Page.captureScreenshot', clip ? { format: 'png', clip } : { format: 'png' })
    await writeFile(path, Buffer.from(data, 'base64'))
  }
  async renderDiagramPng(): Promise<Buffer> {
    const html = `<!doctype html><html><body style="margin:0;background:#fbf7ee;">
<svg xmlns="http://www.w3.org/2000/svg" width="560" height="210" viewBox="0 0 560 210">
  <rect x="0.5" y="0.5" width="559" height="209" fill="#fbf7ee" stroke="#dcd3be" stroke-width="1"/>
  <line x1="60" y1="105" x2="310" y2="105" stroke="#c8bfa9" stroke-width="1"/>
  <line x1="185" y1="22" x2="185" y2="188" stroke="#c8bfa9" stroke-width="1"/>
  <polygon points="185,48 255,105 185,162 115,105" fill="#f0e8d5" stroke="#141414" stroke-width="1.6"/>
  <polygon points="255,105 155,22 155,188" fill="rgba(26,69,200,0.13)" stroke="#1a45c8" stroke-width="1.5"/>
  <line x1="210" y1="20" x2="300" y2="190" stroke="#9e2a2b" stroke-width="2" stroke-dasharray="6 4"/>
  <circle cx="255" cy="105" r="4.5" fill="#141414"/>
  <text x="264" y="101" font-family="Georgia, serif" font-style="italic" font-size="14" fill="#141414">x</text>
  <text x="148" y="109" font-family="Georgia, serif" font-size="12" fill="#4b473e">ℓ₁ ball</text>
  <text x="86" y="42" font-family="Georgia, serif" font-style="italic" font-size="13" fill="#1a45c8">D(‖·‖₁, x)</text>
  <text x="275" y="40" font-family="Georgia, serif" font-style="italic" font-size="13" fill="#9e2a2b">x + ker(A)</text>
  <g transform="translate(340,42)" font-family="system-ui, -apple-system, sans-serif" fill="#2c2924">
    <text x="0" y="16" font-size="12.5" font-weight="600">Null-Space Conic Optimality</text>
    <text x="0" y="44" font-size="11.5" fill="#5b564c">Exact recovery holds iff the null space</text>
    <text x="0" y="62" font-size="11.5" fill="#5b564c">intersects the descent cone only at 0.</text>
    <line x1="0" y1="84" x2="18" y2="84" stroke="#1a45c8" stroke-width="2"/>
    <text x="26" y="88" font-size="11" fill="#1a45c8">Descent cone D(‖·‖₁, x)</text>
    <line x1="0" y1="108" x2="18" y2="108" stroke="#9e2a2b" stroke-width="2" stroke-dasharray="4 3"/>
    <text x="26" y="112" font-size="11" fill="#9e2a2b">Feasible affine subspace x + ker(A)</text>
  </g>
</svg></body></html>`
    await this.goto('data:text/html;charset=utf-8,' + encodeURIComponent(html))
    await new Promise((r) => setTimeout(r, 120))
    const { data } = await this.send('Page.captureScreenshot', {
      format: 'png',
      clip: { x: 0, y: 0, width: 560, height: 210, scale: 2 },
    })
    return Buffer.from(data, 'base64')
  }
}

async function launchBrowser(profileDir: string) {
  const bin = findChromeBinary()
  const isHeadlessShell = bin.includes('headless_shell') || bin.includes('headless-shell')
  const args = [
    ...(isHeadlessShell ? [] : ['--headless=new']),
    '--no-sandbox',
    '--disable-gpu',
    '--disable-dev-shm-usage',
    '--password-store=basic',
    '--hide-scrollbars',
    '--remote-debugging-port=0',
    `--user-data-dir=${profileDir}`,
    'about:blank',
  ]
  const proc = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'] })
  const wsBase = await new Promise<string>((res, rej) => {
    let stderr = ''
    const timer = setTimeout(() => rej(new Error(`Browser start timeout. stderr:\n${stderr}`)), 15000)
    proc.stderr.on('data', (chunk) => {
      stderr += String(chunk)
      const match = stderr.match(/DevTools listening on (ws:\/\/[^\s]+)/)
      if (match) {
        clearTimeout(timer)
        res(match[1]!)
      }
    })
    proc.once('exit', (code) => {
      clearTimeout(timer)
      rej(new Error(`Browser exited early (${code}). stderr:\n${stderr}`))
    })
  })

  const port = new URL(wsBase).port
  const targets = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()) as Array<{
    type: string
    webSocketDebuggerUrl: string
  }>
  const pageTarget = targets.find((t) => t.type === 'page') ?? targets[0]
  if (!pageTarget) throw new Error('No page target found in DevTools')
  const ws = new WebSocket(pageTarget.webSocketDebuggerUrl)
  await new Promise<void>((res, rej) => {
    ws.addEventListener('open', () => res())
    ws.addEventListener('error', (e) => rej(new Error(`WS error: ${String(e)}`)))
  })
  const cdp = new CdpClient(ws)
  await cdp.send('Page.enable')
  await cdp.send('Runtime.enable')
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: 1340,
    height: 760,
    deviceScaleFactor: 1.75,
    mobile: false,
  })
  return {
    cdp,
    close: async () => {
      try {
        ws.close()
      } catch {
        // Ignore close errors.
      }
      proc.kill('SIGTERM')
    },
  }
}

async function seedDemoLibrary(dataDir: string, figBytes: Buffer) {
  const service = await createApp({ dataDir, port: 3210, queue: false })
  const { store, files } = service

  const figHash = createHash('sha256').update(figBytes).digest('hex')
  await mkdir(join(dataDir, 'assets'), { recursive: true })
  await writeFile(join(dataDir, 'assets', figHash), figBytes)

  const mathFolder = store.createFolder('数学与优化', null)
  const sparseFolder = store.createFolder('稀疏恢复与高维统计', mathFolder.id)
  const convexFolder = store.createFolder('凸分析与优化', mathFolder.id)
  const probFolder = store.createFolder('概率与随机矩阵', mathFolder.id)
  const physicsFolder = store.createFolder('物理与光学', null)
  const opticsFolder = store.createFolder('计算成像与傅里叶光学', physicsFolder.id)
  const infoFolder = store.createFolder('机器学习与信息论', null)

  async function addDemoDoc(
    filename: string,
    bytes: Buffer,
    format: 'pdf' | 'epub',
    folderIds: string[],
    title: string,
    authors: string[],
    pageCount: number,
    blocks: BlockDraft[],
  ) {
    const hash = createHash('sha256').update(bytes).digest('hex')
    await writeFile(files.original(hash), bytes)
    const doc = store.addDocument({ filename, format, hash, folderIds, setIds: [] }).document
    const normalized = canonicalizeBlockDrafts(blocks)
    store.publish(doc.id, { ...normalized, pageCount }, { title, authors })
    return store.document(doc.id)
  }

  const csDoc = await addDemoDoc(
    'Compressive_Sensing.pdf',
    await makeStyledPdf({
      style: 'swiss',
      titleLines: ['A Mathematical', 'Introduction to', 'Compressive Sensing'],
      subtitle: 'Applied and Numerical Harmonic Analysis',
      authors: 'Simon Foucart · Holger Rauhut',
      series: 'Birkhäuser · Swiss Monograph',
      edition: 'SYNTHETIC DEMO · 625 PAGES',
      bg: [0.1, 0.21, 0.36],
      accent: [0.88, 0.64, 0.24],
    }),
    'pdf',
    [sparseFolder.id],
    'A Mathematical Introduction to Compressive Sensing',
    ['Simon Foucart', 'Holger Rauhut'],
    625,
    [
      { type: 'title', page: 281, providerPageIndex: 280, headingLevel: 1, text: 'Chapter 9 · Exact Recovery via Conic Geometry' },
      { type: 'title', page: 281, providerPageIndex: 280, headingLevel: 2, text: '9.1 Descent Cones and Null-Space Optimality' },
      {
        type: 'paragraph',
        page: 281,
        providerPageIndex: 280,
        text: 'Theorem 9.3. An $s$-sparse vector $x \\in \\mathbb{R}^N$ is the unique minimizer of $\\|z\\|_1$ subject to $Az = Ax$ if and only if the null space $\\ker(A)$ misses the descent cone:',
      },
      {
        type: 'equation',
        page: 281,
        providerPageIndex: 280,
        text: '\\mathcal{D}(\\|\\cdot\\|_1, x) = \\mathrm{cone}\\{ z : \\|x + z\\|_1 \\le \\|x\\|_1 \\}, \\quad \\ker(A) \\cap \\mathcal{D} = \\{0\\}',
      },
      {
        type: 'image',
        page: 281,
        providerPageIndex: 280,
        assetPath: `sha256/${figHash}`,
        text: 'Figure 9.1 · Geometric optimality: ker(A) intersects the descent cone D(||·||₁, x) of the ℓ₁ ball trivially at x.',
      },
      { type: 'title', page: 282, providerPageIndex: 281, headingLevel: 2, text: '9.2 Gaussian Width and Phase Transitions' },
      {
        type: 'paragraph',
        page: 282,
        providerPageIndex: 281,
        text: 'Under standard Gaussian measurements $A \\in \\mathbb{R}^{m \\times N}$, exact recovery holds with high probability once $m$ exceeds the squared Gaussian width $w^2(\\mathcal{D}(\\|\\cdot\\|_1, x)) \\asymp 2s \\ln(eN/s)$.',
      },
      { type: 'title', page: 289, providerPageIndex: 288, headingLevel: 2, text: '9.3 Stable Recovery under Noisy Measurements' },
    ],
  )

  const boydDoc = await addDemoDoc(
    'Convex_Optimization.pdf',
    await makeStyledPdf({
      style: 'cambridge',
      titleLines: ['Convex', 'Optimization'],
      subtitle: 'Duality, KKT Conditions, and Interior-Point Methods',
      authors: 'Stephen Boyd · Lieven Vandenberghe',
      series: 'Cambridge University Press',
      edition: 'SYNTHETIC DEMO · 716 PAGES',
      bg: [0.42, 0.14, 0.15],
      accent: [0.95, 0.92, 0.85],
    }),
    'pdf',
    [convexFolder.id],
    'Convex Optimization',
    ['Stephen Boyd', 'Lieven Vandenberghe'],
    716,
    [{ type: 'title', page: 215, providerPageIndex: 214, headingLevel: 1, text: 'Chapter 5 · Duality' }],
  )

  const hdpDoc = await addDemoDoc(
    'High_Dimensional_Probability.pdf',
    await makeStyledPdf({
      style: 'swiss',
      titleLines: ['High-Dimensional', 'Probability'],
      subtitle: 'An Introduction with Applications in Data Science',
      authors: 'Roman Vershynin',
      series: 'Cambridge Statistical Series',
      edition: 'SYNTHETIC DEMO · 308 PAGES',
      bg: [0.13, 0.27, 0.23],
      accent: [0.8, 0.72, 0.4],
    }),
    'pdf',
    [probFolder.id, sparseFolder.id],
    'High-Dimensional Probability',
    ['Roman Vershynin'],
    308,
    [{ type: 'title', page: 173, providerPageIndex: 172, headingLevel: 1, text: 'Chapter 7 · Gaussian Processes' }],
  )

  const bornDoc = await addDemoDoc(
    'Principles_of_Optics.pdf',
    await makeStyledPdf({
      style: 'springer',
      titleLines: ['Principles of', 'Optics'],
      subtitle: 'Electromagnetic Theory of Propagation & Diffraction',
      authors: 'Max Born · Emil Wolf',
      series: 'Classic Optical Physics · 7th Edition',
      edition: 'SYNTHETIC DEMO · 986 PAGES',
      bg: [0.12, 0.28, 0.62],
      accent: [0.95, 0.78, 0.22],
    }),
    'pdf',
    [opticsFolder.id],
    'Principles of Optics',
    ['Max Born', 'Emil Wolf'],
    986,
    [{ type: 'title', page: 1, providerPageIndex: 0, headingLevel: 1, text: 'Chapter 1 · Basic Properties of the Electromagnetic Field' }],
  )

  const goodmanDoc = await addDemoDoc(
    'Introduction_to_Fourier_Optics.pdf',
    await makeStyledPdf({
      style: 'swiss',
      titleLines: ['Introduction to', 'Fourier Optics'],
      subtitle: 'Diffraction, Spatial Filtering & Wavefront Propagation',
      authors: 'Joseph W. Goodman',
      series: 'Physical & Computational Optics',
      edition: 'SYNTHETIC DEMO · 518 PAGES',
      bg: [0.17, 0.24, 0.3],
      accent: [0.58, 0.78, 0.88],
    }),
    'pdf',
    [opticsFolder.id],
    'Introduction to Fourier Optics',
    ['Joseph W. Goodman'],
    518,
    [{ type: 'title', page: 63, providerPageIndex: 62, headingLevel: 1, text: 'Chapter 4 · Fresnel and Fraunhofer Diffraction' }],
  )

  const golubDoc = await addDemoDoc(
    'Matrix_Computations.pdf',
    await makeStyledPdf({
      style: 'cambridge',
      titleLines: ['Matrix', 'Computations'],
      subtitle: 'Orthogonalization, SVD, and Iterative Methods',
      authors: 'Gene H. Golub · Charles F. Van Loan',
      series: 'Johns Hopkins Studies in Mathematical Sciences',
      edition: 'SYNTHETIC DEMO · 780 PAGES',
      bg: [0.18, 0.2, 0.26],
      accent: [0.91, 0.88, 0.82],
    }),
    'pdf',
    [mathFolder.id],
    'Matrix Computations',
    ['Gene H. Golub', 'Charles F. Van Loan'],
    780,
    [{ type: 'title', page: 1, providerPageIndex: 0, headingLevel: 1, text: 'Chapter 2 · Matrix Analysis' }],
  )

  const coverDoc = await addDemoDoc(
    'Elements_of_Information_Theory.pdf',
    await makeStyledPdf({
      style: 'springer',
      titleLines: ['Elements of', 'Information Theory'],
      subtitle: 'Entropy, Channel Capacity, and Rate Distortion',
      authors: 'Thomas M. Cover · Joy A. Thomas',
      series: 'Wiley Series in Telecommunications',
      edition: 'SYNTHETIC DEMO · 776 PAGES',
      bg: [0.19, 0.22, 0.31],
      accent: [0.93, 0.68, 0.28],
    }),
    'pdf',
    [infoFolder.id],
    'Elements of Information Theory',
    ['Thomas M. Cover', 'Joy A. Thomas'],
    776,
    [{ type: 'title', page: 13, providerPageIndex: 12, headingLevel: 1, text: 'Chapter 2 · Entropy, Relative Entropy, and Mutual Information' }],
  )

  const hastieDoc = await addDemoDoc(
    'Statistical_Learning_with_Sparsity.pdf',
    await makeStyledPdf({
      style: 'swiss',
      titleLines: ['Statistical Learning', 'with Sparsity'],
      subtitle: 'The Lasso and Generalizations',
      authors: 'Trevor Hastie · Robert Tibshirani · Martin Wainwright',
      series: 'Monographs on Statistics & Applied Probability',
      edition: 'SYNTHETIC DEMO · 362 PAGES',
      bg: [0.24, 0.19, 0.3],
      accent: [0.85, 0.72, 0.88],
    }),
    'pdf',
    [sparseFolder.id, infoFolder.id],
    'Statistical Learning with Sparsity',
    ['Trevor Hastie', 'Robert Tibshirani', 'Martin Wainwright'],
    362,
    [{ type: 'title', page: 1, providerPageIndex: 0, headingLevel: 1, text: 'Chapter 2 · The Lasso for Linear Models' }],
  )

  const mackayDoc = await addDemoDoc(
    'Information_Theory_MacKay.epub',
    await makeCoverlessEpub(),
    'epub',
    [infoFolder.id],
    'Information Theory, Inference, and Learning Algorithms',
    ['David J. C. MacKay'],
    640,
    [{ type: 'title', page: 1, providerPageIndex: 0, headingLevel: 1, text: '1. Introduction to Information Theory' }],
  )

  const donohoDoc = await addDemoDoc(
    'Donoho_Compressed_Sensing.pdf',
    await makeStyledPdf({
      style: 'paper',
      titleLines: ['Compressed Sensing'],
      authors: 'David L. Donoho',
      series: 'IEEE Transactions on Information Theory · Preprint',
      edition: '18 PAGES',
      bg: [0.96, 0.95, 0.92],
      accent: [0.68, 0.2, 0.16],
      fg: [0.12, 0.12, 0.12],
    }),
    'pdf',
    [sparseFolder.id],
    'Compressed Sensing',
    ['David L. Donoho'],
    18,
    [{ type: 'title', page: 1, providerPageIndex: 0, headingLevel: 1, text: '1. Introduction' }],
  )

  for (const job of store.jobs()) {
    job.state = 'ready'
    job.stage = '已完成解析'
    store.saveJob(job)
  }

  const coreSetFolder = store.saveSetFolder(null, '本学期核心精读', null)
  const opticsSetFolder = store.saveSetFolder(null, '光学与信息论', null)
  const csSet = store.saveSet(
    null,
    '压缩感知与锥几何专题',
    [csDoc.id, hdpDoc.id, hastieDoc.id, donohoDoc.id],
    coreSetFolder.id,
  )
  store.saveSet(null, '凸优化与矩阵分析', [boydDoc.id, golubDoc.id], coreSetFolder.id)
  store.saveSet(null, '计算成像与物理光学', [bornDoc.id, goodmanDoc.id], opticsSetFolder.id)
  store.saveSet(null, '信息论与统计推断', [coverDoc.id, mackayDoc.id], opticsSetFolder.id)

  const keyRead = store.saveKey(null, '压缩感知专题 · 伴读密钥', ['read', 'summary'], [csSet.id])
  store.run('UPDATE keys SET token_secret=? WHERE id=?', DEMO_TOKEN, keyRead.id)

  const keyOrg = store.saveKey(
    null,
    '课程文献整理助手',
    ['read', 'summary', 'organize', 'manage_attachments'],
    [],
    [{ folderId: coreSetFolder.id, recursive: true }],
  )
  store.run('UPDATE keys SET token_secret=? WHERE id=?', DEMO_TOKEN + '_org', keyOrg.id)

  proposeManagement(store, keyOrg.id, 'attachments', {
    operations: [
      {
        kind: 'add_note',
        documentRef: csDoc.id,
        name: 'ch9-conic-geometry-notes.md',
        text:
          '# 第 9 章精读笔记：下降锥与零空间充要条件\n\n' +
          '- 精确恢复充要条件：$\\ker(A) \\cap \\mathcal{D}(\\|\\cdot\\|_1, x) = \\{0\\}$\n' +
          '- 相变采样复杂度由球面截断高斯宽度 $w^2(\\mathcal{D}(\\|\\cdot\\|_1, x))$ 决定。',
      },
    ],
    reason: '核对第 281 页定理与几何示意图后，新增章节脉络笔记',
  })
  store.propose(
    keyOrg.id,
    [{ kind: 'add_document_folders', documentRef: boydDoc.id, folderRefs: [sparseFolder.id] }],
    '为《Convex Optimization》补充关联「稀疏恢复与高维统计」分支（保留原分类）',
  )

  return { service, csDocId: csDoc.id }
}

async function main() {
  const dataDir = await mkdtemp(join(tmpdir(), 'lr-showcase-data-'))
  const profileDir = await mkdtemp(join(tmpdir(), 'lr-showcase-chrome-'))
  await mkdir(SCREENSHOT_DIR, { recursive: true })

  let browser: Awaited<ReturnType<typeof launchBrowser>> | undefined
  let service: Awaited<ReturnType<typeof createApp>> | undefined
  let http: ReturnType<Awaited<ReturnType<typeof createApp>>['app']['listen']> | undefined

  try {
    browser = await launchBrowser(profileDir)
    const { cdp } = browser
    const figBytes = await cdp.renderDiagramPng()

    const seeded = await seedDemoLibrary(dataDir, figBytes)
    service = seeded.service
    http = service.app.listen(0, '127.0.0.1')
    await new Promise<void>((res) => http!.once('listening', res))
    const port = (http.address() as { port: number }).port
    const baseUrl = `http://127.0.0.1:${port}`

    // 1. Swiss Academic Library Shelf (10 books/papers)
    await cdp.goto(`${baseUrl}/`)
    await cdp.waitUntil('document.querySelectorAll(".book-entry").length === 10', 15000, '10 book cards')
    await cdp.waitUntil(
      '[...document.querySelectorAll(".book-cover-img")].length >= 9 && [...document.querySelectorAll(".book-cover-img")].every((img) => img.complete)',
      15000,
      'cover images loaded',
    )
    await cdp.eval('document.fonts.ready')
    await new Promise((r) => setTimeout(r, 400))
    await cdp.screenshot(join(SCREENSHOT_DIR, '01-library.png'))

    // 2. Warm Paper Structured Reader + KaTeX + Geometric Figure + Outline
    await cdp.eval(`
      localStorage.setItem('literature-reader:reader-tone:v1', 'sepia');
      localStorage.setItem('literature-reader:render-math:v1', '1');
    `)
    await cdp.goto(`${baseUrl}/?doc=${encodeURIComponent(seeded.csDocId)}&tab=structured&page=281`)
    await cdp.waitUntil('document.querySelectorAll(".katex").length >= 2', 15000, 'KaTeX rendered equations')
    await cdp.waitUntil(
      'Boolean(document.querySelector("img[src*=\\"/assets/\\"]")?.complete && document.querySelector("img[src*=\\"/assets/\\"]")?.naturalWidth > 0)',
      15000,
      'inline figure loaded',
    )
    await cdp.eval(`
      const outlineBtn = [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === '目录');
      if (outlineBtn) outlineBtn.click();
    `)
    await cdp.waitUntil('Boolean(document.querySelector(".outline"))', 10000, 'outline panel open')
    await cdp.eval('document.fonts.ready')
    await new Promise((r) => setTimeout(r, 400))
    await cdp.screenshot(join(SCREENSHOT_DIR, '02-reader.png'))

    // 3. Scoped Keys & Booklist Isolation Editor Modal
    await cdp.eval(`localStorage.setItem('literature-reader:reader-tone:v1', 'white')`)
    await cdp.goto(`${baseUrl}/`)
    await cdp.waitUntil('document.querySelectorAll(".sidebar-mode-btn").length === 3', 15000, 'sidebar modes ready')
    await cdp.eval(`
      const keysBtn = [...document.querySelectorAll('.sidebar-mode-btn')].find((b) => b.textContent?.trim() === '密钥');
      if (keysBtn) keysBtn.click();
    `)
    await cdp.waitUntil('document.querySelectorAll(".key-swiss-entry").length >= 2', 10000, 'keys page rendered')
    await cdp.eval(`
      const editBtn = [...document.querySelectorAll('.key-swiss-entry button')].find((b) => b.textContent?.includes('编辑授权'));
      if (editBtn) editBtn.click();
    `)
    await cdp.waitUntil('Boolean(document.querySelector(".key-editor-modal"))', 10000, 'key editor modal open')
    await new Promise((r) => setTimeout(r, 400))
    await cdp.screenshot(join(SCREENSHOT_DIR, '03-scoped-access.png'))

    // 4. Human-in-the-Loop Approvals Queue
    await cdp.goto(`${baseUrl}/?view=approvals`)
    await cdp.waitUntil(
      'document.querySelectorAll(".card.proposal").length === 2 && document.body.textContent?.includes("ch9-conic-geometry-notes.md")',
      15000,
      'pending proposals rendered',
    )
    await new Promise((r) => setTimeout(r, 350))
    await cdp.screenshot(join(SCREENSHOT_DIR, '04-approvals.png'))
  } finally {
    await browser?.close()
    if (http) {
      http.closeAllConnections()
      await new Promise<void>((res) => http!.close(() => res()))
    }
    await service?.close()
    await rm(dataDir, { recursive: true, force: true })
    await rm(profileDir, { recursive: true, force: true })
  }
}

await main()
console.log(`Generated showcase screenshots in ${SCREENSHOT_DIR}`)
