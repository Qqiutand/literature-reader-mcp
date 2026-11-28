import { useState, type ClipboardEvent } from 'react'
import katex from 'katex'
import 'katex/dist/katex.min.css'

const katexCache = new Map<string, string>()
const strictKatexCache = new Map<string, string | null>()
const MAX_KATEX_CACHE = 1200

function cacheSet<V>(map: Map<string, V>, key: string, value: V) {
  if (map.size >= MAX_KATEX_CACHE) {
    const oldest = map.keys().next().value
    if (oldest !== undefined) map.delete(oldest)
  }
  map.set(key, value)
}

function renderKatexCached(tex: string, displayMode: boolean): string | null {
  const trimmed = tex.trim()
  if (!trimmed || trimmed.length > 4000) return null
  const key = (displayMode ? 'D:' : 'I:') + trimmed
  const hit = katexCache.get(key)
  if (hit !== undefined) return hit
  try {
    const html = katex.renderToString(trimmed, {
      displayMode,
      throwOnError: false,
      strict: 'ignore',
      trust: false,
      output: 'html',
      maxExpand: 500,
      maxSize: 20,
    })
    cacheSet(katexCache, key, html)
    return html
  } catch {
    return null
  }
}

function renderKatexStrict(tex: string, displayMode: boolean): string | null {
  const trimmed = tex.trim()
  if (!trimmed || trimmed.length > 4000) return null
  const key = (displayMode ? 'DS:' : 'IS:') + trimmed
  if (strictKatexCache.has(key)) return strictKatexCache.get(key) ?? null
  try {
    const html = katex.renderToString(trimmed, {
      displayMode,
      throwOnError: true,
      strict: 'ignore',
      trust: false,
      output: 'html',
      maxExpand: 500,
      maxSize: 20,
    })
    cacheSet(strictKatexCache, key, html)
    cacheSet(katexCache, (displayMode ? 'D:' : 'I:') + trimmed, html)
    return html
  } catch {
    cacheSet(strictKatexCache, key, null)
    return null
  }
}

type Segment =
  | { kind: 'text'; value: string }
  | { kind: 'math'; raw: string; tex: string; display: boolean }

const MATH_TOKEN_RE =
  /(\$\$[\s\S]+?\$\$|\\\[[\s\S]+?\\\]|\\\([\s\S]+?\\\)|\$(?!\s)(?:\\.|[^$\\\n])+?(?<!\s)\$|\$(?=\s*(?:[^$\\\n]*?[\\^_={}]))(?:\\.|[^$\\\n])+?\$)/g

const CURRENCY_TEXT_RE = /^\$\d+(?:[.,]\d+)?\s+[A-Za-z]/
const CURRENCY_MATH_CHAR_RE = /[\\^_={}+\-*/<>]/
const BARE_LATEX_HINT_RE = /[\\^]|_\{|_[0-9]\b|\b[A-Za-z]_[A-Za-z0-9]\b/
const URL_RE = /https?:\/\/\S+/g

const MATH_FUNCTION_OR_DIFF_RE =
  /^(?:sin|cos|tan|cot|sec|csc|arcsin|arccos|arctan|sinh|cosh|tanh|log|ln|lg|exp|sup|inf|min|max|lim|limsup|liminf|det|dim|ker|tr|rank|diag|cov|var|arg|argmin|argmax|sgn|mod|Pr|Re|Im|deg|gcd|lcm|d[xyztsuvwpqXYZTSUVWPQPBMWFHG])$/

const RELATION_COMMAND_RE =
  /^\\(?:to|mapsto|rightarrow|leftarrow|leftrightarrow|Rightarrow|Leftarrow|Leftrightarrow|in|notin|ni|subset|subseteq|supset|supseteq|subsetneq|supsetneq|cup|cap|setminus|times|otimes|oplus|cdot|circ|le|leq|ge|geq|ne|neq|approx|sim|simeq|cong|equiv|propto|ll|gg|prec|succ|preceq|succeq|parallel|perp|mid|colon)\b/

function stripMathTextCommands(text: string): string {
  return text.replace(
    /\\(?:text|mathrm|mathbf|mathit|mathsf|mathtt|mathcal|mathbb|operatorname|mbox|hbox)\s*\{(?:[^{}]|\{[^{}]*\})*\}/g,
    ' ',
  )
}

function hasProseWord(inner: string): boolean {
  const stripped = stripMathTextCommands(inner).replace(/\\[A-Za-z]+/g, ' ')
  const matches = stripped.match(/[A-Za-z]{2,}/g)
  if (!matches) return false
  return matches.some((word) => !MATH_FUNCTION_OR_DIFF_RE.test(word))
}

function readBalanced(text: string, openIdx: number, openCh: string, closeCh: string, maxSpan = 260): number {
  if (text[openIdx] !== openCh) return -1
  const limit = Math.min(text.length, openIdx + maxSpan)
  let depth = 0
  for (let i = openIdx; i < limit; i += 1) {
    const ch = text[i]!
    if (ch === '\n') return -1
    if (ch === '\\') {
      i += 1
      continue
    }
    if (ch === openCh) depth += 1
    else if (ch === closeCh) {
      depth -= 1
      if (depth === 0) return i + 1
    }
  }
  return -1
}

function readScriptTail(text: string, pos: number): number {
  let idx = pos
  while (idx < text.length) {
    const wsMatch = /^[ \t]*/.exec(text.slice(idx))
    const afterWs = idx + (wsMatch?.[0].length ?? 0)
    const ch = text[afterWs]
    if (ch !== '^' && ch !== '_') break
    const afterOp = afterWs + 1
    const ws2 = /^[ \t]*/.exec(text.slice(afterOp))
    const argStart = afterOp + (ws2?.[0].length ?? 0)
    if (argStart >= text.length) break
    if (text[argStart] === '{') {
      const end = readBalanced(text, argStart, '{', '}', 200)
      if (end < 0) break
      idx = end
      continue
    }
    const atom = /^(?:\\[A-Za-z]+|[A-Za-z0-9])/.exec(text.slice(argStart))
    if (!atom) break
    idx = argStart + atom[0].length
  }
  return idx
}

function readBalancedLeftRight(text: string, start: number): number {
  if (!text.startsWith('\\left', start)) return -1
  const afterLeft = text[start + 5]
  if (!afterLeft || /[A-Za-z]/.test(afterLeft)) return -1
  const lineEnd = text.indexOf('\n', start)
  const limit = Math.min(lineEnd >= 0 ? lineEnd : text.length, start + 600)
  let depth = 0
  let i = start
  while (i < limit) {
    if (text.startsWith('\\left', i) && (!text[i + 5] || !/[A-Za-z]/.test(text[i + 5]!))) {
      depth += 1
      i += 5
      continue
    }
    if (text.startsWith('\\right', i) && (!text[i + 6] || !/[A-Za-z]/.test(text[i + 6]!))) {
      depth -= 1
      i += 6
      // Consume the delimiter immediately after \right (e.g. \right), \right\|, \right.)
      while (i < limit && (text[i] === ' ' || text[i] === '\t')) i += 1
      if (i < limit) {
        if (text[i] === '\\') {
          const cmd = /^\\(?:[A-Za-z]+|\|)/.exec(text.slice(i))
          i += cmd ? cmd[0].length : 2
        } else {
          i += 1
        }
      }
      if (depth === 0) return readScriptTail(text, i)
      continue
    }
    i += 1
  }
  return -1
}

type LexKind = 'strong' | 'weak_atom' | 'op' | 'comma' | 'space' | 'prose'

interface LexToken {
  kind: LexKind
  raw: string
}

function tokenizeBareLatex(text: string): LexToken[] {
  const tokens: LexToken[] = []
  let i = 0
  while (i < text.length) {
    const ch = text[i]!

    // 1. \left ... \right
    if (ch === '\\' && text.startsWith('\\left', i)) {
      const end = readBalancedLeftRight(text, i)
      if (end > i) {
        tokens.push({ kind: 'strong', raw: text.slice(i, end) })
        i = end
        continue
      }
    }

    // 2. \begin{env} ... \end{env}
    if (ch === '\\' && text.startsWith('\\begin{', i)) {
      const envMatch = /^\\begin\{([A-Za-z0-9*]+)\}/.exec(text.slice(i))
      if (envMatch) {
        const endTag = `\\end{${envMatch[1]}}`
        const endIdx = text.indexOf(endTag, i + envMatch[0].length)
        if (endIdx >= 0 && endIdx - i < 2000) {
          const end = endIdx + endTag.length
          tokens.push({ kind: 'strong', raw: text.slice(i, end) })
          i = end
          continue
        }
      }
    }

    // 3. Escaped brace set \{ ... \}
    if (ch === '\\' && text[i + 1] === '{') {
      const closeIdx = text.indexOf('\\}', i + 2)
      const nlIdx = text.indexOf('\n', i + 2)
      if (closeIdx >= 0 && (nlIdx < 0 || closeIdx < nlIdx) && closeIdx - i < 260) {
        const end = readScriptTail(text, closeIdx + 2)
        tokens.push({ kind: 'strong', raw: text.slice(i, end) })
        i = end
        continue
      }
    }

    // 4. Single-letter function call f(...) with optional script tail
    if (/[A-Za-z]/.test(ch) && text[i + 1] === '(' && (i === 0 || !/[A-Za-z0-9]/.test(text[i - 1]!))) {
      const closeEnd = readBalanced(text, i + 1, '(', ')', 180)
      if (closeEnd > i + 2) {
        const inner = text.slice(i + 2, closeEnd - 1)
        if (!hasProseWord(inner)) {
          const tailEnd = readScriptTail(text, closeEnd)
          const raw = text.slice(i, tailEnd)
          const hasStrongInner = tailEnd > closeEnd || BARE_LATEX_HINT_RE.test(inner)
          tokens.push({ kind: hasStrongInner ? 'strong' : 'weak_atom', raw })
          i = tailEnd
          continue
        }
      }
    }

    // 5. Balanced (...) or [...] with optional script tail
    if (ch === '(' || ch === '[') {
      const closeCh = ch === '(' ? ')' : ']'
      const closeEnd = readBalanced(text, i, ch, closeCh, 240)
      if (closeEnd > i + 1) {
        const inner = text.slice(i + 1, closeEnd - 1)
        if (!hasProseWord(inner)) {
          const tailEnd = readScriptTail(text, closeEnd)
          const hasTail = tailEnd > closeEnd
          const hasStrongInner = BARE_LATEX_HINT_RE.test(inner)
          if (hasTail || hasStrongInner) {
            tokens.push({ kind: 'strong', raw: text.slice(i, tailEnd) })
            i = tailEnd
            continue
          }
          if (inner.trim() !== '' && /^[A-Za-z0-9\s,+\-*/'=<>|()]+$/.test(inner)) {
            tokens.push({ kind: 'weak_atom', raw: text.slice(i, closeEnd) })
            i = closeEnd
            continue
          }
        }
      }
      tokens.push({ kind: 'prose', raw: ch })
      i += 1
      continue
    }

    // 6. LaTeX command: \cmd[...]{...}{...}^..._... or spacing/delimiter commands
    if (ch === '\\') {
      const cmdMatch = /^(?:\\[A-Za-z]+|\\(?:\||[,;:!{}]))/.exec(text.slice(i))
      if (cmdMatch) {
        let end = i + cmdMatch[0].length
        if (/^\\[A-Za-z]+$/.test(cmdMatch[0])) {
          // Consume optional [...] arguments and required {...} arguments
          while (end < text.length) {
            const ws = /^[ \t]*/.exec(text.slice(end))
            const nextPos = end + (ws?.[0].length ?? 0)
            if (text[nextPos] === '[') {
              const bEnd = readBalanced(text, nextPos, '[', ']', 120)
              if (bEnd > nextPos && !hasProseWord(text.slice(nextPos + 1, bEnd - 1))) {
                end = bEnd
                continue
              }
            }
            if (text[nextPos] === '{') {
              const gEnd = readBalanced(text, nextPos, '{', '}', 260)
              if (gEnd > nextPos) {
                end = gEnd
                continue
              }
            }
            break
          }
        }
        end = readScriptTail(text, end)
        tokens.push({ kind: 'strong', raw: text.slice(i, end) })
        i = end
        continue
      }
      tokens.push({ kind: 'prose', raw: ch })
      i += 1
      continue
    }

    // 7. Scripted atom: e.g. C_{0}, x_1, L^2, 10^{-4}, f_{\theta,\eta}
    const baseMatch = /^[A-Za-z0-9]+/.exec(text.slice(i))
    if (baseMatch) {
      const afterBase = i + baseMatch[0].length
      const tailEnd = readScriptTail(text, afterBase)
      if (tailEnd > afterBase) {
        const raw = text.slice(i, tailEnd)
        if (
          !raw.includes('^') &&
          !raw.includes('{') &&
          !/^(?:d[A-Za-z]|[A-Za-z]|[A-Z]{1,2})_[A-Za-z0-9]$/.test(raw)
        ) {
          const snake = /^[A-Za-z0-9_]+/.exec(text.slice(i))!
          tokens.push({ kind: 'prose', raw: snake[0] })
          i += snake[0].length
          continue
        }
        tokens.push({ kind: 'strong', raw })
        i = tailEnd
        continue
      }
      // 8. Plain ASCII word or number
      const word = baseMatch[0]
      if (/^\d+$/.test(word)) {
        const numMatch = /^\d+(?:\.\d+)?/.exec(text.slice(i))!
        tokens.push({ kind: 'weak_atom', raw: numMatch[0] })
        i += numMatch[0].length
        continue
      }
      if (word.length === 1 || MATH_FUNCTION_OR_DIFF_RE.test(word)) {
        tokens.push({ kind: 'weak_atom', raw: word })
      } else {
        tokens.push({ kind: 'prose', raw: word })
      }
      i += word.length
      continue
    }

    // 9. Operators
    const opMatch = /^(?::=|<=|>=|!=|[=+\-*/<>|~'])/.exec(text.slice(i))
    if (opMatch) {
      tokens.push({ kind: 'op', raw: opMatch[0] })
      i += opMatch[0].length
      continue
    }

    // 10. Comma
    if (ch === ',') {
      tokens.push({ kind: 'comma', raw: ',' })
      i += 1
      continue
    }

    // 11. Horizontal space
    const spaceMatch = /^[ \t]+/.exec(text.slice(i))
    if (spaceMatch) {
      tokens.push({ kind: 'space', raw: spaceMatch[0] })
      i += spaceMatch[0].length
      continue
    }

    // 12. Other punctuation / CJK / newline
    tokens.push({ kind: 'prose', raw: ch })
    i += 1
  }
  return tokens
}

function isAmbiguousArticle(raw: string): boolean {
  return raw === 'a' || raw === 'A' || raw === 'I'
}

function isRelationOrOpToken(tok: LexToken | undefined): boolean {
  if (!tok) return false
  if (tok.kind === 'op') return true
  if (tok.kind === 'strong') return RELATION_COMMAND_RE.test(tok.raw)
  return false
}

function emitSliceSegments(slice: LexToken[], out: Segment[]) {
  if (!slice.some((t) => t.kind === 'strong')) {
    out.push({ kind: 'text', value: slice.map((t) => t.raw).join('') })
    return
  }

  let lo = 0
  let hi = slice.length - 1
  const trimSpaces = () => {
    while (lo <= hi && slice[lo]!.kind === 'space') lo += 1
    while (hi >= lo && slice[hi]!.kind === 'space') hi -= 1
  }
  trimSpaces()

  while (lo <= hi && slice[lo]!.kind === 'op' && !['-', '+', '|'].includes(slice[lo]!.raw)) {
    lo += 1
    trimSpaces()
  }
  const hasMultipleBars = slice.slice(lo, hi + 1).filter((t) => t.raw === '|').length >= 2
  while (
    hi >= lo &&
    slice[hi]!.kind === 'op' &&
    slice[hi]!.raw !== "'" &&
    !(slice[hi]!.raw === '|' && hasMultipleBars)
  ) {
    hi -= 1
    trimSpaces()
  }

  // Guard ambiguous 1-char English articles ("a", "A", "I") at edges unless joined by an operator/relation
  while (lo <= hi && slice[lo]!.kind === 'weak_atom' && isAmbiguousArticle(slice[lo]!.raw)) {
    let nextIdx = lo + 1
    while (nextIdx <= hi && slice[nextIdx]!.kind === 'space') nextIdx += 1
    if (nextIdx <= hi && isRelationOrOpToken(slice[nextIdx])) break
    lo += 1
    trimSpaces()
  }
  while (hi >= lo && slice[hi]!.kind === 'weak_atom' && (slice[hi]!.raw === 'a' || slice[hi]!.raw === 'I')) {
    let prevIdx = hi - 1
    while (prevIdx >= lo && slice[prevIdx]!.kind === 'space') prevIdx -= 1
    if (prevIdx >= lo && isRelationOrOpToken(slice[prevIdx])) break
    hi -= 1
    trimSpaces()
  }

  const prefixText = slice
    .slice(0, lo)
    .map((t) => t.raw)
    .join('')
  const suffixText = slice
    .slice(hi + 1)
    .map((t) => t.raw)
    .join('')
  const core = slice.slice(lo, hi + 1)

  if (core.length > 0 && core.some((t) => t.kind === 'strong')) {
    const tex = core.map((t) => t.raw).join('')
    if (renderKatexStrict(tex, false)) {
      if (prefixText) out.push({ kind: 'text', value: prefixText })
      out.push({ kind: 'math', raw: '$' + tex + '$', tex, display: false })
      if (suffixText) out.push({ kind: 'text', value: suffixText })
      return
    }
    // Fallback: try validating individual strong tokens inside the slice so one bad token doesn't drop all others
    if (prefixText) out.push({ kind: 'text', value: prefixText })
    for (const tok of core) {
      if (tok.kind === 'strong' && renderKatexStrict(tok.raw, false)) {
        out.push({ kind: 'math', raw: '$' + tok.raw + '$', tex: tok.raw, display: false })
      } else {
        out.push({ kind: 'text', value: tok.raw })
      }
    }
    if (suffixText) out.push({ kind: 'text', value: suffixText })
    return
  }

  out.push({ kind: 'text', value: slice.map((t) => t.raw).join('') })
}

function splitBareLatexPlain(chunk: string): Segment[] {
  if (!BARE_LATEX_HINT_RE.test(chunk)) return [{ kind: 'text', value: chunk }]
  const tokens = tokenizeBareLatex(chunk)
  const segments: Segment[] = []
  let i = 0
  while (i < tokens.length) {
    if (tokens[i]!.kind === 'prose' || tokens[i]!.kind === 'comma') {
      segments.push({ kind: 'text', value: tokens[i]!.raw })
      i += 1
      continue
    }
    const start = i
    while (i < tokens.length && tokens[i]!.kind !== 'prose' && tokens[i]!.kind !== 'comma') {
      i += 1
    }
    emitSliceSegments(tokens.slice(start, i), segments)
  }
  return segments
}

function splitBareLatex(text: string): Segment[] {
  if (!BARE_LATEX_HINT_RE.test(text)) return [{ kind: 'text', value: text }]
  const out: Segment[] = []
  let lastIndex = 0
  URL_RE.lastIndex = 0
  let m: RegExpExecArray | null
  while ((m = URL_RE.exec(text)) !== null) {
    if (m.index > lastIndex) {
      out.push(...splitBareLatexPlain(text.slice(lastIndex, m.index)))
    }
    out.push({ kind: 'text', value: m[0] })
    lastIndex = m.index + m[0].length
  }
  if (lastIndex < text.length) {
    out.push(...splitBareLatexPlain(text.slice(lastIndex)))
  }
  return out
}

function appendMergedSegments(target: Segment[], items: Segment[]) {
  for (const item of items) {
    if (item.kind === 'text' && target.length > 0 && target[target.length - 1]!.kind === 'text') {
      ;(target[target.length - 1] as { kind: 'text'; value: string }).value += item.value
    } else if (item.kind !== 'text' || item.value !== '') {
      target.push(item)
    }
  }
}

function splitMathSegments(text: string): Segment[] | null {
  const hasExplicitCandidate = text.includes('$') || text.includes('\\(') || text.includes('\\[')
  const hasBareCandidate = BARE_LATEX_HINT_RE.test(text)
  if (!hasExplicitCandidate && !hasBareCandidate) return null

  const segments: Segment[] = []
  let lastIndex = 0
  let hasMath = false

  if (hasExplicitCandidate) {
    MATH_TOKEN_RE.lastIndex = 0
    let m: RegExpExecArray | null
    while ((m = MATH_TOKEN_RE.exec(text)) !== null) {
      const raw = m[0]
      if (
        raw.startsWith('$') &&
        !raw.startsWith('$$') &&
        CURRENCY_TEXT_RE.test(raw) &&
        !CURRENCY_MATH_CHAR_RE.test(raw.slice(1, -1))
      ) {
        continue
      }
      if (m.index > lastIndex) {
        const plain = text.slice(lastIndex, m.index)
        const bare = splitBareLatex(plain)
        if (bare.some((s) => s.kind === 'math')) hasMath = true
        appendMergedSegments(segments, bare)
      }
      let display = false
      let tex = raw
      if (raw.startsWith('$$') && raw.endsWith('$$')) {
        display = true
        tex = raw.slice(2, -2)
      } else if (raw.startsWith('\\[') && raw.endsWith('\\]')) {
        display = true
        tex = raw.slice(2, -2)
      } else if (raw.startsWith('\\(') && raw.endsWith('\\)')) {
        tex = raw.slice(2, -2)
      } else {
        tex = raw.slice(1, -1)
      }
      segments.push({ kind: 'math', raw, tex, display })
      hasMath = true
      lastIndex = m.index + raw.length
    }
  }

  if (lastIndex < text.length) {
    const tail = text.slice(lastIndex)
    const bare = splitBareLatex(tail)
    if (bare.some((s) => s.kind === 'math')) hasMath = true
    appendMergedSegments(segments, bare)
  }

  return hasMath ? segments : null
}

function unwrapEquationDelimiters(raw: string): { tex: string; rawCopy: string } {
  const t = raw.trim()
  if (t.startsWith('$$') && t.endsWith('$$') && t.length > 4) {
    return { tex: t.slice(2, -2), rawCopy: raw }
  }
  if (t.startsWith('\\[') && t.endsWith('\\]') && t.length > 4) {
    return { tex: t.slice(2, -2), rawCopy: raw }
  }
  return { tex: t, rawCopy: `$$${t}$$` }
}

/**
 * Intercepts Ctrl/Cmd+C inside `.structured` so selecting across KaTeX formulas
 * or multiple blocks copies clean raw LaTeX text (and strips UI chrome like `¶12` or `第 5 页`).
 */
export function handleStructuredCopy(e: ClipboardEvent<HTMLElement>) {
  const sel = window.getSelection()
  if (!sel || sel.isCollapsed || sel.rangeCount === 0) return
  const range = sel.getRangeAt(0)
  const fragment = range.cloneContents()
  const hasMathOrUi =
    fragment.querySelector?.('[data-raw-tex], .block-ordinal, .block-copy-btn, .page-divider') != null
  if (!hasMathOrUi) {
    // Also check if selection is entirely inside a single [data-raw-tex] span
    const host = (
      range.commonAncestorContainer.nodeType === Node.ELEMENT_NODE
        ? (range.commonAncestorContainer as Element)
        : range.commonAncestorContainer.parentElement
    )?.closest?.('[data-raw-tex]')
    if (host) {
      const raw = host.getAttribute('data-raw-tex')
      if (raw) {
        e.preventDefault()
        e.clipboardData.setData('text/plain', raw)
      }
    }
    return
  }

  for (const ui of fragment.querySelectorAll('.block-ordinal, .block-copy-btn, .page-divider')) {
    ui.remove()
  }
  for (const mathNode of fragment.querySelectorAll('[data-raw-tex]')) {
    const raw = mathNode.getAttribute('data-raw-tex') ?? ''
    mathNode.replaceWith(document.createTextNode(raw))
  }

  const wrapper = document.createElement('div')
  wrapper.appendChild(fragment)
  // Preserve paragraph breaks cleanly
  const blocks = wrapper.querySelectorAll('section.block, p, h3, pre')
  let text = ''
  if (blocks.length > 1) {
    const parts: string[] = []
    for (const sec of wrapper.querySelectorAll('section.block')) {
      const t = sec.textContent?.trim()
      if (t) parts.push(t)
    }
    text = parts.length > 0 ? parts.join('\n\n') : (wrapper.textContent ?? '')
  } else {
    text = wrapper.textContent ?? ''
  }

  if (text) {
    e.preventDefault()
    e.clipboardData.setData('text/plain', text)
  }
}

function InlineSegments({ segments }: { segments: Segment[] }) {
  return (
    <>
      {segments.map((seg, idx) => {
        if (seg.kind === 'text') return <span key={idx}>{seg.value}</span>
        const html = renderKatexCached(seg.tex, seg.display)
        if (!html) return <span key={idx}>{seg.raw}</span>
        return (
          <span
            key={idx}
            className={seg.display ? 'katex-block-host' : 'katex-inline-host'}
            data-raw-tex={seg.raw}
            dangerouslySetInnerHTML={{ __html: html }}
          />
        )
      })}
    </>
  )
}

export function StructuredBlockBody({
  block,
  renderMath,
}: {
  block: { type: string; text: string }
  renderMath: boolean
}) {
  const text = block.text ?? ''
  if (!renderMath) {
    if (block.type === 'title') return <h3>{text}</h3>
    return block.type === 'equation' ? <pre className="raw-equation">{text}</pre> : <p>{text}</p>
  }

  if (block.type === 'equation') {
    const { tex, rawCopy } = unwrapEquationDelimiters(text)
    const html = renderKatexCached(tex, true)
    if (!html) return <pre className="raw-equation">{text}</pre>
    return (
      <div
        className="rendered-equation"
        data-raw-tex={rawCopy}
        dangerouslySetInnerHTML={{ __html: html }}
      />
    )
  }

  if (block.type === 'code' || block.type === 'table') {
    return <p>{text}</p>
  }

  const segments = splitMathSegments(text)
  if (block.type === 'title') {
    return <h3>{segments ? <InlineSegments segments={segments} /> : text}</h3>
  }

  if (!segments) {
    return <p>{text}</p>
  }

  return (
    <p>
      <InlineSegments segments={segments} />
    </p>
  )
}

export function CopyBlockButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false)
  if (!text?.trim()) return null
  return (
    <button
      type="button"
      className={'block-copy-btn' + (copied ? ' copied' : '')}
      title="复制此段原文（保留原始 LaTeX 公式）"
      aria-label="复制段落原文"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text)
          setCopied(true)
          setTimeout(() => setCopied(false), 1400)
        } catch {
          // Ignore clipboard errors.
        }
      }}
    >
      {copied ? '已复制' : '复制'}
    </button>
  )
}
