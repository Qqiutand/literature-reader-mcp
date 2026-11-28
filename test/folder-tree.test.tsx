import { afterEach, describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { FolderTree, readCollapsedFolders, collapsedFoldersStorageKey } from '../web/FolderTree.tsx'

const folders = [
  { id: 'math', name: '数学', parent_id: null },
  { id: 'probability', name: '概率论', parent_id: 'math' },
  { id: 'random', name: '随机过程', parent_id: 'probability' },
  { id: 'optics', name: '光学', parent_id: null },
]
function render(collapsed: string[] = [], selectedId = 'probability') {
  return renderToStaticMarkup(
    <FolderTree
      folders={folders}
      documents={[{ id: 'doc', folder_ids: ['random', 'optics'] }]}
      selectedId={selectedId}
      collapsed={new Set(collapsed)}
      onToggle={() => {}}
      onSelect={() => {}}
      onEdit={() => {}}
      onCreateChild={() => {}}
    />,
  )
}

afterEach(() => vi.unstubAllGlobals())

describe('sidebar document folder folding', () => {
  it('renders nested folders with separate toggle, selection and management buttons', () => {
    const html = render()
    expect(html).toContain('aria-label="收起分类 数学" aria-expanded="true"')
    expect(html).toContain('aria-label="收起分类 概率论" aria-expanded="true"')
    expect(html).toContain('title="随机过程"')
    expect(html).toContain('class="folder-nav-select" title="数学"')
    expect(html).toContain('aria-label="编辑分类 数学"')
    expect(html).toContain('aria-label="创建子分类 数学"')
    expect(html).not.toContain('aria-label="收起分类 光学"')
    expect(html).toContain('class="nav-folder active"')
  })

  it('hides a collapsed branch without hiding its siblings or changing ancestor counts', () => {
    const html = render(['math'])
    expect(html).toContain('aria-label="展开分类 数学" aria-expanded="false"')
    expect(html).not.toContain('title="概率论"')
    expect(html).not.toContain('title="随机过程"')
    expect(html).toContain('title="光学"')
    expect(html.match(/class="folder-count">1</g)).toHaveLength(2)
  })

  it('preserves nested folding when the parent is expanded again', () => {
    const html = render(['probability'])
    expect(html).toContain('title="概率论"')
    expect(html).toContain('aria-label="展开分类 概率论" aria-expanded="false"')
    expect(html).not.toContain('title="随机过程"')
    expect(render([])).toContain('title="随机过程"')
  })

  it('loads saved IDs even before the initial library snapshot arrives', () => {
    const getItem = vi.fn(() => JSON.stringify(['math', 'probability', 'math', 42, null]))
    vi.stubGlobal('localStorage', { getItem })
    expect([...readCollapsedFolders()]).toEqual(['math', 'probability'])
    expect(getItem).toHaveBeenCalledWith(collapsedFoldersStorageKey)
  })

  it.each([null, 'broken JSON', '{}', 'null'])('ignores missing or malformed preferences (%s)', (saved) => {
    vi.stubGlobal('localStorage', { getItem: () => saved })
    expect(readCollapsedFolders().size).toBe(0)
  })

  it('continues when local storage is unavailable', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('SecurityError')
      },
    })
    expect(readCollapsedFolders().size).toBe(0)
  })
})
