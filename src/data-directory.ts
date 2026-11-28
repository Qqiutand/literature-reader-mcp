import { realpath } from 'node:fs/promises'
import { dirname, join, relative, resolve, sep } from 'node:path'

export async function validateDataDirectory(path: string, projectRoot = resolve(import.meta.dirname, '..')) {
  const absolute = resolve(path)
  let parent = absolute
  const missing: string[] = []
  while (true) {
    try {
      parent = await realpath(parent)
      break
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      const next = dirname(parent)
      if (next === parent) throw error
      missing.unshift(relative(next, parent))
      parent = next
    }
  }
  const target = join(parent, ...missing),
    project = await realpath(projectRoot)
  if (target === project || target.startsWith(project + sep))
    throw new Error(
      '数据目录不能放在 literature-reader-mcp 项目内。请使用 ~/.local/share/literature-reader 或其他项目外目录。',
    )
  return target
}
