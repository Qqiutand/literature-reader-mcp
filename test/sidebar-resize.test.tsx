import { afterEach, describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import {
  SidebarResizeHandle,
  clampSidebarWidth,
  defaultSidebarWidth,
  readSidebarWidth,
  sidebarWidthLimits,
  sidebarWidthStorageKey,
} from '../web/SidebarResize.tsx'

afterEach(() => vi.unstubAllGlobals())

describe('resizable library sidebar', () => {
  it('keeps the existing responsive defaults before a width is saved', () => {
    expect([500, 800, 1000, 1400, 1700].map(defaultSidebarWidth)).toEqual([165, 185, 205, 236, 252])
  })

  it('bounds desktop widths and reserves room for the reading area', () => {
    expect(sidebarWidthLimits(1400)).toEqual({ min: 200, max: 600 })
    expect(clampSidebarWidth(450, 1400)).toBe(450)
    expect(clampSidebarWidth(100, 1400)).toBe(200)
    expect(clampSidebarWidth(900, 1400)).toBe(600)
    expect(clampSidebarWidth(600, 900)).toBe(480)
    expect(clampSidebarWidth(600, 821)).toBe(401)
    expect(clampSidebarWidth(NaN, 1400)).toBe(236)
  })

  it('reads only the sidebar preference and preserves it independently of folding', () => {
    const getItem = vi.fn(() => '420')
    vi.stubGlobal('localStorage', { getItem })
    expect(readSidebarWidth()).toBe(420)
    expect(getItem).toHaveBeenCalledWith(sidebarWidthStorageKey)
    expect(getItem).toHaveBeenCalledTimes(1)
  })

  it.each([null, 'null', '[]', '{}', 'true', '"420"', 'broken JSON', '0', '-50', '1e400'])(
    'ignores invalid saved widths (%s)',
    (saved) => {
      vi.stubGlobal('localStorage', { getItem: () => saved })
      expect(readSidebarWidth()).toBeUndefined()
    },
  )

  it('works when browser storage is blocked', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('SecurityError')
      },
    })
    expect(readSidebarWidth()).toBeUndefined()
  })

  it('exposes an accessible keyboard-focusable separator with width limits', () => {
    const html = renderToStaticMarkup(
      <SidebarResizeHandle width={420} min={200} max={600} onResize={() => {}} onReset={() => {}} />,
    )
    expect(html).toContain('role="separator"')
    expect(html).toContain('aria-label="调整侧栏宽度"')
    expect(html).toContain('aria-controls="library-sidebar"')
    expect(html).toContain('aria-valuenow="420"')
    expect(html).toContain('aria-valuemin="200"')
    expect(html).toContain('aria-valuemax="600"')
    expect(html).toContain('tabindex="0"')
    expect(html).not.toContain('sidebar-resize-shield')
  })
})
