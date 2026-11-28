import { it, expect } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import NoteMarkdown from '../web/Markdown.tsx'
it('renders note formulas and tables without enabling raw HTML, scripts or external image requests', () => {
  const html = renderToStaticMarkup(
    <NoteMarkdown
      text={
        '# Notes\n\n$$\\frac{a^2+b^2}{c^2}$$\n\n<script>alert(1)</script>\n\n[x](javascript:alert(1))\n\n![private](https://example.com/track)\n\n| a | b |\n| - | - |\n| 1 | 2 |'
      }
    />,
  )
  expect(html).toContain('katex')
  expect(html).toContain('<mfrac>')
  expect(html).toContain('<table>')
  expect(html).not.toContain('<script')
  expect(html).not.toContain('href="javascript:')
  expect(html).not.toContain('<img')
})
