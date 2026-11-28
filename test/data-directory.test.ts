import { it, expect } from 'vitest'
import { mkdir, symlink } from 'node:fs/promises'
import { join } from 'node:path'
import { temp } from './helpers.ts'
import { validateDataDirectory } from '../src/data-directory.ts'
it('keeps data outside the source project even through symlinks', async () => {
  const root = await temp(),
    project = join(root, 'project')
  await mkdir(project)
  await expect(validateDataDirectory(join(project, 'data'), project)).rejects.toThrow('项目内')
  await symlink(project, join(root, 'alias'))
  await expect(validateDataDirectory(join(root, 'alias', 'data'), project)).rejects.toThrow('项目内')
  expect(await validateDataDirectory(join(root, 'library'), project)).toBe(join(root, 'library'))
})
