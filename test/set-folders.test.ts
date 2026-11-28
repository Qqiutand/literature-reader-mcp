import { describe, it, expect } from 'vitest'
import { fixture, add } from './helpers.ts'
import { invoke } from '../src/mcp.ts'

describe('reading-set directories and dynamic key grants', () => {
  it('supports nested directories and checks explicit, recursive and nonrecursive grants dynamically', async () => {
    const { store } = await fixture()
    try {
      const doc = add(store),
        root = store.saveSetFolder(null, 'Research', null),
        child = store.saveSetFolder(null, 'Probability', root.id),
        other = store.saveSetFolder(null, 'Private', null)
      const parentSet = store.saveSet(null, 'Parent', [doc.id], root.id),
        nested = store.saveSet(null, 'Child', [doc.id], child.id),
        privateSet = store.saveSet(null, 'Private', [doc.id], other.id)
      const key = store.saveKey(null, 'Scoped', ['read'], [], [{ folderId: root.id, recursive: false }]),
        token = key.token_secret
      expect(store.authorizedSets(key.id).map((s) => s.id)).toEqual([parentSet.id])
      store.saveKey(key.id, key.name, ['read'], [], [{ folderId: root.id, recursive: true }])
      expect(new Set(store.authorizedSets(key.id).map((s) => s.id))).toEqual(
        new Set([parentSet.id, nested.id]),
      )
      const later = store.saveSet(null, 'Later', [doc.id], child.id)
      expect(store.resolveSet(key.id, later.id).id).toBe(later.id)
      expect(() => store.resolveSet(key.id, privateSet.id)).toThrow()
      store.saveSet(nested.id, nested.name, nested.documentIds, other.id)
      expect(() => store.resolveSet(key.id, nested.id)).toThrow()
      store.saveKey(key.id, key.name, ['read'], [nested.id], [{ folderId: root.id, recursive: true }])
      expect(store.resolveSet(key.id, nested.id).id).toBe(nested.id)
      expect(store.key(key.id).token_secret).toBe(token)
      const list = invoke(store, key.id, 'reader_list_sets', {}, 'x') as any
      expect(list.items.find((s: any) => s.setRef === later.id).folderPath).toBe('Research / Probability')
      store.saveSetFolder(child.id, child.name, other.id)
      expect(() => store.resolveSet(key.id, later.id)).toThrow()
    } finally {
      store.close()
    }
  })
  it('rejects cycles and invalid grants transactionally without changing existing permissions', async () => {
    const { store } = await fixture()
    try {
      const root = store.saveSetFolder(null, 'Root', null),
        child = store.saveSetFolder(null, 'Child', root.id)
      expect(() => store.saveSetFolder(root.id, root.name, child.id)).toThrow()
      expect(() => store.saveSetFolder(null, 'Root', null)).toThrow()
      const key = store.saveKey(null, 'Read', ['read'], [], [{ folderId: root.id, recursive: true }])
      expect(() =>
        store.saveKey(
          key.id,
          'Wrong',
          ['rename'],
          [],
          [{ folderId: 'setfolder_missing123', recursive: true }],
        ),
      ).toThrow()
      expect(store.key(key.id).permissions).toEqual(['read'])
      expect(store.setFolder(root.id).parent_id).toBeNull()
    } finally {
      store.close()
    }
  })
})
