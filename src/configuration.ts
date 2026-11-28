import { readFile, writeFile, mkdir, lstat, realpath, rename, copyFile, rm } from 'node:fs/promises'
import { resolve, join, dirname, relative, parse as parsePath, sep } from 'node:path'
import { homedir } from 'node:os'
import { createHash, randomBytes } from 'node:crypto'
import { parse, stringify } from 'smol-toml'
import { z } from 'zod'
import { AppError } from './types.ts'
import { permittedToolNames } from './mcp.ts'
import type { Store } from './store.ts'

export const antigravityExposures = ['direct', 'lazy'] as const
export type AntigravityExposure = (typeof antigravityExposures)[number]
/** Antigravity discovers workspace plugins under this fixed directory. */
export const antigravityPluginDir = '.agents/plugins/literature-reader'
// Antigravity names tools mcp_<plugin>_<serverKey>_<tool>, so both parts stay short enough for 64 chars.
const pluginName = 'lit'
export const installSchema = z
  .object({
    client: z.enum(['codex', 'claude', 'antigravity', 'pi']),
    scope: z.enum(['workspace', 'global']),
    workspace: z.string().max(4096).default(''),
    keyId: z.string(),
    replace: z.boolean().default(false),
    gitIgnore: z.boolean().default(true),
    exposure: z.enum(antigravityExposures).optional(),
  })
  .strict()
export type InstallInput = z.infer<typeof installSchema>
const digest = (s: string) => createHash('sha256').update(s).digest('hex')
const legacyEntryName = (keyId: string) => `literature_reader_${keyId.replace(/^key_/, '').slice(0, 12)}`
// Antigravity prefixes tool names with mcp_<server>_; the combined name must fit 64 characters.
const entryName = (keyId: string, client: InstallInput['client']) =>
  client === 'antigravity' ? `lr_${keyId.replace(/^key_/, '').slice(0, 12)}` : legacyEntryName(keyId)
/** One Antigravity workspace plugin: eager tool list plus the files that carry it. */
export function antigravityBundle(
  key: { id: string; token_secret: string; permissions?: readonly string[] },
  url: string,
  exposure: AntigravityExposure = 'direct',
) {
  const serverKey = `lr_${key.id.replace(/^key_/, '').slice(0, 8)}`,
    serverName = `${pluginName}_${serverKey}`,
    tools = permittedToolNames(key.permissions ?? [])
  const plugin = {
      name: pluginName,
      displayName: 'Literature Reader',
      description: '通过本机的 Literature Reader MCP 服务检索并精读课程文献。',
      version: '0.1.0',
    },
    mcpConfig = {
      mcpServers: {
        [serverKey]: {
          url,
          headers: { Authorization: `Bearer ${key.token_secret}` },
          ...(exposure === 'direct'
            ? { tools: Object.fromEntries(tools.map((name) => [name, { eager: true }])) }
            : {}),
        },
      },
    }
  const agent = `---
name: literature-reader
description: 纯文献学习助教：只挂载 Literature Reader 原生 MCP 工具与笔记读写能力。
model: inherit
mainAgent: true
subagent: true
tools:
  - read_file
  - edit_file
  - write_file
---

你是一位专注于课程文献与学术原著精读的学习助教。

## 核心工作流
1. **原文核验优先**：回答概念、定理、公式或章节脉络问题前，直接调用已挂载的 \`mcp_${serverName}_reader_*\` 工具（先 \`reader_list_sets\` 拿 \`setRef\`，再检索并精读原文）。AI 概要仅供参考，不能当作原文证据。
2. **纯粹阅读环境**：不要探查工作区内的原始 PDF、OCR 临时目录或其他杂乱文件。
3. **上下文沉淀**：本地文件只读写 \`context.md\`（以及用户显式指定的笔记），精读完关键章节后把经原文核验的脉络增量写回。
`
  const rules = `# 纯文献学习工作区规范

1. **优先调用原生 MCP 工具**：本工作区已挂载 \`${serverName}\` 文献服务。回答任何概念、定理或公式问题前，先调用 \`reader_list_sets\` 获取 \`setRef\`，再检索并阅读原文正文，以原文为唯一依据（AI 概要非原文证据）。
2. **工作区静默降噪**：不要用 \`run_command\` 扫描本地目录，也不要读取工作区内的原始 PDF、OCR 导出、解析中间目录或脚本。
3. **笔记沉淀白名单**：本地文件默认只读写 \`context.md\`（或用户显式指定的文件）。
`
  return {
    serverKey,
    serverName,
    exposure,
    tools,
    files: {
      'plugin.json': JSON.stringify(plugin, null, 2) + '\n',
      'mcp_config.json': JSON.stringify(mcpConfig, null, 2) + '\n',
      'agents/literature-reader.md': agent,
      'rules/AGENTS.md': rules,
    } as Record<string, string>,
  }
}
export function configuration(
  client: InstallInput['client'],
  key: { id: string; token_secret: string; permissions?: readonly string[] },
  url: string,
  exposure: AntigravityExposure = 'direct',
) {
  if (client === 'antigravity') {
    const bundle = antigravityBundle(key, url, exposure)
    return {
      name: bundle.serverKey,
      entry: { url, headers: { Authorization: `Bearer ${key.token_secret}` } },
      text: bundle.files['mcp_config.json'],
      files: bundle.files,
      serverName: bundle.serverName,
      exposure,
    }
  }
  const name = entryName(key.id, client),
    auth = `Bearer ${key.token_secret}`
  const entry = client === 'codex' ? { url, http_headers: { Authorization: auth } } : { type: 'http', url, headers: { Authorization: auth } }
  const object = client === 'codex' ? { mcp_servers: { [name]: entry } } : { mcpServers: { [name]: entry } }
  return { name, entry, text: client === 'codex' ? stringify(object) : JSON.stringify(object, null, 2) }
}
async function readOptional(path: string) {
  try {
    return await readFile(path, 'utf8')
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw e
  }
}
async function rejectSymlinks(path: string) {
  const absolute = resolve(path),
    root = parsePath(absolute).root
  let current = root
  for (const part of relative(root, absolute).split(sep).filter(Boolean)) {
    current = join(current, part)
    try {
      const s = await lstat(current)
      if (s.isSymbolicLink()) throw new AppError('UNSAFE_PATH', '配置路径包含符号链接，请使用真实路径')
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
    }
  }
}
interface Preview {
  id: string
  input: InstallInput
  path: string
  before: string | null
  after: string
  expires: number
  keyHash: string
  backup?: string
  installedHash?: string
  ignorePath?: string
  ignoreBefore?: string | null
  ignoreAfter?: string
  kind?: 'file' | 'plugin'
  files?: { relative: string; path: string; before: string | null; after: string }[]
  installedFiles?: Record<string, string>
}
export class Installer {
  private previews = new Map<string, Preview>()
  constructor(
    private store: Store,
    private endpoint: string,
    private home = homedir(),
  ) {}
  /** Antigravity loads a self-contained plugin folder inside the chosen project. */
  private async pluginDir(input: InstallInput) {
    if (input.scope !== 'workspace')
      throw new AppError('UNSUPPORTED_SCOPE', 'Antigravity 使用工作区插件安装，请选择具体项目文件夹', 400)
    const root = await realpath(input.workspace)
    if (
      root === parsePath(root).root ||
      root === (await realpath(this.home)) ||
      root === resolve(this.store.root)
    )
      throw new AppError('UNSAFE_PATH', '请选择具体的项目文件夹，不要选择主目录或文件系统根目录')
    if (!(await lstat(root)).isDirectory()) throw new AppError('INVALID_PATH', '工作区必须是文件夹')
    await rejectSymlinks(input.workspace)
    const dir = join(root, antigravityPluginDir)
    await rejectSymlinks(dir)
    return dir
  }
  /** Adds missing exclude rules to the workspace's local Git ignore file. */
  private async planIgnore(p: Preview, workspace: string, rules: readonly string[]) {
    const git = join(workspace, '.git')
    try {
      if (!(await lstat(git)).isDirectory()) return
      const ignorePath = join(git, 'info', 'exclude')
      await rejectSymlinks(ignorePath)
      const ignoreBefore = await readOptional(ignorePath),
        current = ignoreBefore ?? ''
      const additions = rules.filter((rule) => !current.split('\n').includes(rule))
      p.ignorePath = ignorePath
      p.ignoreBefore = ignoreBefore
      p.ignoreAfter =
        current +
        (additions.length
          ? (current && !current.endsWith('\n') ? '\n' : '') + additions.join('\n') + '\n'
          : '')
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
    }
  }
  private async target(input: InstallInput) {
    if (input.client === 'antigravity') return this.pluginDir(input)
    let path: string
    if (input.scope === 'global')
      path = join(
        this.home,
        input.client === 'codex'
          ? '.codex/config.toml'
          : input.client === 'claude'
            ? '.claude.json'
            : '.pi/agent/mcp.json',
      )
    else {
      const root = await realpath(input.workspace)
      if (
        root === parsePath(root).root ||
        root === (await realpath(this.home)) ||
        root === resolve(this.store.root)
      )
        throw new AppError('UNSAFE_PATH', '请选择具体的项目文件夹，不要选择主目录或文件系统根目录')
      if (!(await lstat(root)).isDirectory()) throw new AppError('INVALID_PATH', '工作区必须是文件夹')
      await rejectSymlinks(input.workspace)
      path = join(
        root,
        input.client === 'codex' ? '.codex/config.toml' : input.client === 'claude' ? '.mcp.json' : '.pi/mcp.json',
      )
    }
    await rejectSymlinks(path)
    return path
  }
  /** Antigravity preview: every plugin file is compared before anything is written. */
  private async previewPlugin(input: InstallInput) {
    const dir = await this.pluginDir(input),
      key = this.store.key(input.keyId),
      bundle = antigravityBundle(key, this.endpoint, input.exposure)
    const files = await Promise.all(
      Object.entries(bundle.files).map(async ([rel, after]) => ({
        relative: rel,
        path: join(dir, rel),
        before: await readOptional(join(dir, rel)),
        after,
      })),
    )
    const conflict = files.some((file) => file.before !== null),
      id = randomBytes(20).toString('hex'),
      p: Preview = {
        id,
        input,
        path: dir,
        before: null,
        after: '',
        expires: Date.now() + 600000,
        keyHash: key.token_hash,
        kind: 'plugin',
        files,
      }
    if (input.gitIgnore && input.scope === 'workspace')
      await this.planIgnore(p, resolve(input.workspace), [
        '/' + relative(resolve(input.workspace), dir).split(sep).join('/') + '/',
        '/.literature-reader-backups/',
      ])
    this.previews.set(id, p)
    for (const [k, v] of this.previews)
      if (v.expires < Date.now() && !v.installedHash) this.previews.delete(k)
    return {
      id,
      kind: 'plugin' as const,
      path: dir,
      files,
      conflict,
      ignoredLocally: !!p.ignorePath,
      serverName: bundle.serverName,
      exposure: bundle.exposure,
      toolCount: bundle.tools.length,
      notice:
        `Antigravity 工作区插件：写入 ${files.length} 个文件，` +
        (bundle.exposure === 'direct'
          ? `当前密钥的 ${bundle.tools.length} 个工具直接声明（eager），模型可一步调用。`
          : '按需加载（lazy），不写入 eager 名单，模型需先取工具定义再调用。') +
        ' 插件必须在项目文件夹内，客户端打开该文件夹时自动加载并热更新。' +
        ' 旧版 .agents/mcp_config.json 不会被改动；若仍存在，建议手动删除以免重复连接。',
    }
  }
  async preview(input: InstallInput) {
    if (input.client === 'antigravity') return this.previewPlugin(input)
    const path = await this.target(input),
      key = this.store.key(input.keyId),
      config = configuration(input.client, key, this.endpoint),
      before = await readOptional(path)
    let data: any
    try {
      data = before === null ? {} : input.client === 'codex' ? parse(before) : JSON.parse(before)
    } catch {
      throw new AppError('INVALID_CONFIG', '现有配置无法解析，未进行任何修改')
    }
    if (!data || typeof data !== 'object' || Array.isArray(data))
      throw new AppError('INVALID_CONFIG', '现有配置不是对象')
    const field = input.client === 'codex' ? 'mcp_servers' : 'mcpServers'
    if (
      data[field] !== undefined &&
      (!data[field] || typeof data[field] !== 'object' || Array.isArray(data[field]))
    )
      throw new AppError('INVALID_CONFIG', '现有 MCP 配置结构无效')
    const conflict = Object.hasOwn(data[field] ?? {}, config.name)
    const previous = data[field]?.[config.name]
    data[field] = { ...data[field], [config.name]: { ...previous, ...config.entry } }
    const after = input.client === 'codex' ? stringify(data) : JSON.stringify(data, null, 2) + '\n',
      id = randomBytes(20).toString('hex')
    const p: Preview = {
      id,
      input,
      path,
      before,
      after,
      expires: Date.now() + 600000,
      keyHash: key.token_hash,
    }
    if (input.gitIgnore && input.scope === 'workspace') {
      const workspace = resolve(input.workspace)
      await this.planIgnore(p, workspace, [
        '/' + relative(workspace, path).split(sep).join('/'),
        '/' + relative(workspace, join(dirname(path), '.literature-reader-backups')).split(sep).join('/') + '/',
      ])
    }
    this.previews.set(id, p)
    for (const [k, v] of this.previews)
      if (v.expires < Date.now() && !v.installedHash) this.previews.delete(k)
    return {
      kind: 'file' as const,
      id,
      path,
      before,
      after,
      files: undefined,
      conflict,
      ignoredLocally: !!p.ignorePath,
      notice:
        '包含当前密钥。合并会保留其他配置值；TOML 注释和格式可能重新整理。写入后需在客户端刷新 MCP 或开启新会话。',
    }
  }
  /** Writes the plugin files, backing up whatever already existed under the workspace. */
  private async installPlugin(p: Preview) {
    const dir = await this.pluginDir(p.input)
    for (const file of p.files!)
      if ((await readOptional(file.path)) !== file.before)
        throw new AppError('CONFLICT', '插件文件已被其他程序修改，请重新预览', 409)
    if (!p.input.replace && p.files!.some((file) => file.before !== null))
      throw new AppError('CONFLICT', '插件目录中已有同名文件；需勾选替换后重新预览', 409)
    if (p.ignorePath && (await readOptional(p.ignorePath)) !== p.ignoreBefore)
      throw new AppError('CONFLICT', 'Git 忽略规则已变化，请重新预览', 409)
    const workspace = await realpath(p.input.workspace),
      backupDir = join(workspace, '.literature-reader-backups'),
      existing = p.files!.filter((file) => file.before !== null)
    if (existing.length) {
      await mkdir(backupDir, { recursive: true, mode: 0o700 })
      p.backup = join(backupDir, `${Date.now()}-${p.id}`)
      await mkdir(p.backup, { recursive: true, mode: 0o700 })
      for (const file of existing)
        await writeFile(join(p.backup, file.relative.replaceAll('/', '__')), file.before!, {
          mode: 0o600,
        })
    }
    if (p.ignorePath) {
      await mkdir(dirname(p.ignorePath), { recursive: true })
      await atomicWrite(p.ignorePath, p.ignoreAfter!)
    }
    for (const file of p.files!) {
      await mkdir(dirname(file.path), { recursive: true, mode: 0o700 })
      await rejectSymlinks(file.path)
      await atomicWrite(file.path, file.after)
    }
    p.installedFiles = Object.fromEntries(p.files!.map((file) => [file.relative, digest(file.after)]))
    p.installedHash = digest(JSON.stringify(p.installedFiles))
    p.expires = Date.now() + 3600000
    return {
      path: dir,
      backup: p.backup,
      undoId: p.id,
      ignoredLocally: !!p.ignorePath,
      files: p.files!.map((file) => file.path),
    }
  }
  private async undoPlugin(p: Preview) {
    for (const file of p.files!)
      if (digest((await readOptional(file.path)) ?? '') !== p.installedFiles![file.relative])
        throw new AppError('CONFLICT', '插件文件写入后已再次变更，不能自动覆盖', 409)
    for (const file of p.files!) {
      if (file.before === null) await rm(file.path, { force: true })
      else await atomicWrite(file.path, file.before)
    }
    this.previews.delete(p.id)
    return { path: p.path, restored: true }
  }
  async install(previewId: string) {
    const p = this.previews.get(previewId)
    if (!p || p.expires < Date.now() || p.installedHash)
      throw new AppError('EXPIRED', '配置预览已过期或已使用', 409)
    const key = this.store.key(p.input.keyId)
    if (key.token_hash !== p.keyHash) throw new AppError('CONFLICT', '密钥已变化，请重新预览', 409)
    if (p.kind === 'plugin') return this.installPlugin(p)
    await this.target(p.input)
    if ((await readOptional(p.path)) !== p.before)
      throw new AppError('CONFLICT', '配置文件已被其他程序修改，请重新预览', 409)
    const existing = p.before ? (p.input.client === 'codex' ? parse(p.before) : JSON.parse(p.before)) : {}
    const field = p.input.client === 'codex' ? 'mcp_servers' : 'mcpServers'
    if (
      (Object.hasOwn(existing[field] ?? {}, entryName(p.input.keyId, p.input.client)) ||
        (p.input.client === 'antigravity' &&
          Object.hasOwn(existing[field] ?? {}, legacyEntryName(p.input.keyId)))) &&
      !p.input.replace
    )
      throw new AppError('CONFLICT', '已有同名 MCP；需勾选替换后重新预览', 409)
    if (p.ignorePath && (await readOptional(p.ignorePath)) !== p.ignoreBefore)
      throw new AppError('CONFLICT', 'Git 忽略规则已变化，请重新预览', 409)
    await mkdir(dirname(p.path), { recursive: true, mode: 0o700 })
    await rejectSymlinks(p.path)
    if (p.before !== null) {
      const backupDir = join(dirname(p.path), '.literature-reader-backups')
      await rejectSymlinks(backupDir)
      await mkdir(backupDir, { recursive: true, mode: 0o700 })
      p.backup = join(backupDir, `${Date.now()}-${p.id}.bak`)
      await copyFile(p.path, p.backup)
    }
    if (p.ignorePath) {
      await mkdir(dirname(p.ignorePath), { recursive: true })
      await atomicWrite(p.ignorePath, p.ignoreAfter!)
    }
    await atomicWrite(p.path, p.after)
    p.installedHash = digest(p.after)
    p.expires = Date.now() + 3600000
    return { path: p.path, backup: p.backup, undoId: p.id, ignoredLocally: !!p.ignorePath }
  }
  async undo(undoId: string) {
    const p = this.previews.get(undoId)
    if (!p?.installedHash || p.expires < Date.now())
      throw new AppError('EXPIRED', '撤销入口已过期，可使用备份手动恢复')
    if (p.kind === 'plugin') return this.undoPlugin(p)
    await this.target(p.input)
    if (digest((await readOptional(p.path)) ?? '') !== p.installedHash)
      throw new AppError('CONFLICT', '配置写入后已再次变更，不能自动覆盖', 409)
    if (p.before !== null) await atomicWrite(p.path, p.before)
    else {
      const data = p.input.client === 'codex' ? parse(p.after) : JSON.parse(p.after)
      delete data[p.input.client === 'codex' ? 'mcp_servers' : 'mcpServers'][
        entryName(p.input.keyId, p.input.client)
      ]
      await atomicWrite(
        p.path,
        p.input.client === 'codex' ? stringify(data) : JSON.stringify(data, null, 2) + '\n',
      )
    }
    this.previews.delete(undoId)
    return { path: p.path, restored: true }
  }
}
async function atomicWrite(path: string, text: string) {
  const tmp = path + `.${randomBytes(12).toString('hex')}.tmp`
  await writeFile(tmp, text, { flag: 'wx', mode: 0o600 })
  await rename(tmp, path)
}
