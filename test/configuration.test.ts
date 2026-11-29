import { describe, it, expect } from 'vitest'
import { lstat, mkdir, readFile, writeFile, symlink } from 'node:fs/promises'
import { join } from 'node:path'
import { parse } from 'smol-toml'
import { Client, InMemoryTransport } from '@modelcontextprotocol/client'
import { Installer, antigravityBundle, antigravityPluginDir, configuration } from '../src/configuration.ts'
import { makeServer } from '../src/mcp.ts'
import { permissions } from '../src/types.ts'
import { fixture, temp } from './helpers.ts'

const read = (path: string) => readFile(path, 'utf8')

describe('client configuration', () => {
  it('keeps every Antigravity plugin tool name within 64 characters', async () => {
    const { store } = await fixture()
    const key = store.saveKey(null, 'All tools', [...permissions], [])
    const bundle = antigravityBundle(key, 'http://localhost:3210/mcp')
    const server = makeServer(store, key.id, 'http://localhost:3210')
    const client = new Client({ name: 'config-test', version: '1' })
    const [a, b] = InMemoryTransport.createLinkedPair()
    try {
      await server.connect(b)
      await client.connect(a)
      const tools = (await client.listTools()).tools
      expect(tools.some((tool) => tool.name === 'reader_get_attachment_management_status')).toBe(true)
      expect(bundle.serverName).toMatch(/^lit_lr_[a-zA-Z0-9_-]{8}$/)
      for (const tool of tools) expect(`mcp_${bundle.serverName}_${tool.name}`).toMatch(/^[a-zA-Z0-9_-]{1,64}$/)
      for (const other of ['claude', 'codex', 'pi'] as const)
        expect(configuration(other, key, 'http://localhost:3210/mcp').name).toMatch(/^literature_reader_/)
    } finally {
      await client.close()
      await server.close()
      store.close()
    }
  })

  it('generates a self-contained Antigravity plugin with eager tools and a secret', async () => {
    const { store } = await fixture()
    try {
      const key = store.saveKey(null, 'Reader', ['read'], [])
      const config = configuration('antigravity', key, 'http://localhost:3210/mcp')
      const files = config.files!
      expect(Object.keys(files).sort()).toEqual([
        'mcp_config.json',
        'plugin.json',
        'rules/AGENTS.md',
      ])
      expect(config.text).toBe(files['mcp_config.json'])
      const plugin = JSON.parse(files['plugin.json'])
      expect(plugin).toMatchObject({ name: 'lit', displayName: 'Literature Reader' })
      expect(Object.keys(plugin).sort()).toEqual(['description', 'displayName', 'name', 'version'])
      const server = JSON.parse(files['mcp_config.json']).mcpServers[config.name]
      expect(server.url).toBe('http://localhost:3210/mcp')
      expect(server.headers.Authorization).toBe(`Bearer ${key.token_secret}`)
      expect(server.serverUrl).toBeUndefined()
      expect(server.type).toBeUndefined()
      const tools = Object.keys(server.tools)
      expect(tools).toContain('reader_read_passage')
      expect(tools).toContain('reader_get_figure')
      expect(tools.every((name) => name.startsWith('reader_'))).toBe(true)
      // Manage-only tools are excluded because this key only has read.
      expect(tools).not.toContain('reader_propose_organization')
      expect(server.tools.reader_read_passage).toEqual({ eager: true })
      expect(files['agents/literature-reader.md']).toBeUndefined()
      expect(files['rules/AGENTS.md']).toContain(config.serverName)
      expect(files['rules/AGENTS.md']).toContain(`mcp_${config.serverName}_reader_*`)
      expect(files['rules/AGENTS.md']).toContain('reader_list_sets')
      expect(files['rules/AGENTS.md']).toContain('reader_get_figure')

      const lazy = configuration('antigravity', key, 'http://localhost:3210/mcp', 'lazy')
      expect(JSON.parse(lazy.files!['mcp_config.json']).mcpServers[lazy.name].tools).toBeUndefined()
      expect(lazy.files!['rules/AGENTS.md']).toContain('call_mcp_tool')
      expect(lazy.files!['rules/AGENTS.md']).toContain(lazy.serverName)
    } finally {
      store.close()
    }
  })

  it('installs the plugin into the project without touching global or sibling configuration', async () => {
    const { store } = await fixture(),
      workspace = await temp(),
      sibling = await temp(),
      home = await temp()
    try {
      const key = store.saveKey(null, 'Project only', ['read'], [])
      const global = join(home, '.gemini/config/mcp_config.json'),
        other = join(sibling, '.agents/plugins/literature-reader/plugin.json')
      const before = JSON.stringify({ mcpServers: { zotero: { serverUrl: 'http://localhost:23120/mcp' } } })
      for (const path of [global, other]) {
        await mkdir(join(path, '..'), { recursive: true })
        await writeFile(path, before)
      }
      const installer = new Installer(store, 'http://localhost:3210/mcp', home)
      const preview: any = await installer.preview({
        client: 'antigravity',
        scope: 'workspace',
        workspace,
        keyId: key.id,
        replace: false,
        gitIgnore: false,
      })
      expect(preview.kind).toBe('plugin')
      expect(preview.path).toBe(join(workspace, antigravityPluginDir))
      expect(preview.files.map((file: any) => file.relative).sort()).toEqual([
        'mcp_config.json',
        'plugin.json',
        'rules/AGENTS.md',
      ])
      expect(preview.conflict).toBe(false)
      expect(preview.notice).not.toContain('.agents/mcp_config.json')
      const installed: any = await installer.install(preview.id)
      expect(installed.files).toHaveLength(3)
      expect(await read(join(workspace, antigravityPluginDir, 'plugin.json'))).toContain('Literature Reader')
      expect(await read(join(workspace, antigravityPluginDir, 'mcp_config.json'))).toContain(key.token_secret)
      expect(await read(global)).toBe(before)
      expect(await read(other)).toBe(before)

      const undo = await installer.undo(installed.undoId)
      expect(undo.restored).toBe(true)
      await expect(read(join(workspace, antigravityPluginDir, 'plugin.json'))).rejects.toThrow()
      await expect(read(join(workspace, antigravityPluginDir, 'rules/AGENTS.md'))).rejects.toThrow()
      expect(await read(global)).toBe(before)

      // Legacy workspace .agents/mcp_config.json triggers an explicit cleanup reminder in notice
      await mkdir(join(workspace, '.agents'), { recursive: true })
      await writeFile(join(workspace, '.agents/mcp_config.json'), '{}')
      const withLegacyPreview: any = await installer.preview({
        client: 'antigravity',
        scope: 'workspace',
        workspace,
        keyId: key.id,
        replace: false,
        gitIgnore: false,
      })
      expect(withLegacyPreview.notice).toContain('.agents/mcp_config.json')
    } finally {
      store.close()
    }
  })

  it('requires replacement before overwriting an existing plugin and rejects global scope', async () => {
    const { store } = await fixture(),
      workspace = await temp(),
      home = await temp()
    try {
      const key = store.saveKey(null, 'Plugin', ['read'], []),
        installer = new Installer(store, 'http://localhost:3210/mcp', home),
        input = {
          client: 'antigravity' as const,
          scope: 'workspace' as const,
          workspace,
          keyId: key.id,
          replace: false,
          gitIgnore: true,
        }
      const first: any = await installer.preview(input)
      await installer.install(first.id)
      await expect(read(join(workspace, '.git/info/exclude'))).rejects.toThrow()

      const again: any = await installer.preview(input)
      expect(again.conflict).toBe(true)
      await expect(installer.install(again.id)).rejects.toThrow('同名')
      const replaced: any = await installer.install((await installer.preview({ ...input, replace: true })).id)
      expect(replaced.backup).toBeTruthy()
      expect(await read(join(replaced.backup!, 'plugin.json'))).toContain('Literature Reader')
      await expect(
        installer.preview({ ...input, scope: 'global' }),
      ).rejects.toThrow(/工作区插件/)

      // Legacy agents/literature-reader.md is backed up and removed on replace, and restored on undo
      const legacyAgentPath = join(workspace, antigravityPluginDir, 'agents/literature-reader.md')
      await mkdir(join(legacyAgentPath, '..'), { recursive: true })
      await writeFile(legacyAgentPath, '---\nname: literature-reader\n---\nlegacy')
      const cleanupPreview: any = await installer.preview({ ...input, replace: true })
      expect(cleanupPreview.conflict).toBe(true)
      expect(cleanupPreview.removedFiles).toEqual(['agents/literature-reader.md'])
      expect(cleanupPreview.notice).toContain('agents/literature-reader.md')
      const cleaned: any = await installer.install(cleanupPreview.id)
      await expect(read(legacyAgentPath)).rejects.toThrow()
      await expect(lstat(join(workspace, antigravityPluginDir, 'agents'))).rejects.toThrow()
      expect(await read(join(cleaned.backup!, 'agents__literature-reader.md'))).toContain('legacy')
      await installer.undo(cleaned.undoId)
      expect(await read(legacyAgentPath)).toContain('legacy')
    } finally {
      store.close()
    }
  })

  it('adds the plugin directory to local Git excludes', async () => {
    const { store } = await fixture(),
      workspace = await temp(),
      home = await temp()
    try {
      const key = store.saveKey(null, 'Git', ['read'], []),
        installer = new Installer(store, 'http://localhost:3210/mcp', home)
      await mkdir(join(workspace, '.git', 'info'), { recursive: true })
      const preview: any = await installer.preview({
        client: 'antigravity',
        scope: 'workspace',
        workspace,
        keyId: key.id,
        replace: false,
        gitIgnore: true,
      })
      expect(preview.ignoredLocally).toBe(true)
      await installer.install(preview.id)
      const exclude = await read(join(workspace, '.git/info/exclude'))
      expect(exclude).toContain(`/${antigravityPluginDir}/`)
      expect(exclude).toContain('/.literature-reader-backups/')
    } finally {
      store.close()
    }
  })

  it.each(['codex', 'claude', 'pi'] as const)('fills credentials and correct schema for %s', async (client) => {
    const { store } = await fixture()
    try {
      const key = store.saveKey(null, 'Config', ['read'], [])
      const c = configuration(client, key, 'http://127.0.0.1:3210/mcp')
      expect(c.text).toContain(key.token_secret)
      if (client === 'codex') expect(parse(c.text)).toHaveProperty('mcp_servers')
      else expect(JSON.parse(c.text).mcpServers[c.name]).toHaveProperty('url')
    } finally {
      store.close()
    }
  })

  it.each(['codex', 'claude', 'pi'] as const)(
    'merges %s without removing other entries, backs up, and restores',
    async (client) => {
      const { store } = await fixture(),
        workspace = await temp(),
        home = await temp()
      try {
        const key = store.saveKey(null, 'Config', ['read'], [])
        const installer = new Installer(store, 'http://localhost:3210/mcp', home)
        const rel =
            client === 'codex' ? '.codex/config.toml' : client === 'claude' ? '.mcp.json' : '.pi/mcp.json',
          path = join(workspace, rel)
        await mkdir(join(workspace, '.git', 'info'), { recursive: true })
        await mkdir(join(path, '..'), { recursive: true })
        const before =
          client === 'codex'
            ? 'model = "existing-model"\n[mcp_servers.other]\nurl = "http://127.0.0.1:9/mcp"\n'
            : JSON.stringify({ custom: true, mcpServers: { other: { url: 'keep' } } })
        await writeFile(path, before)
        const p = await installer.preview({
          client,
          scope: 'workspace',
          workspace,
          keyId: key.id,
          replace: false,
          gitIgnore: true,
        })
        const installed = await installer.install(p.id)
        expect(await read(installed.backup!)).toBe(before)
        const written = await read(path)
        expect(written).toContain(client === 'codex' ? 'existing-model' : '"custom": true')
        expect(written).toContain('other')
        expect(await read(join(workspace, '.git/info/exclude'))).toContain(rel)
        await installer.undo(installed.undoId)
        expect(await read(path)).toBe(before)
      } finally {
        store.close()
      }
    },
  )

  it('rejects changed files, symlink targets and revoked credentials', async () => {
    const { store } = await fixture(),
      workspace = await temp(),
      home = await temp()
    try {
      const key = store.saveKey(null, 'Config', ['read'], []),
        installer = new Installer(store, 'http://localhost:3210/mcp', home),
        input = {
          client: 'claude' as const,
          scope: 'workspace' as const,
          workspace,
          keyId: key.id,
          replace: false,
          gitIgnore: false,
        }
      const p = await installer.preview(input)
      await writeFile(join(workspace, '.mcp.json'), '{}')
      await expect(installer.install(p.id)).rejects.toThrow('修改')
      const w2 = await temp()
      await symlink(join(workspace, '.mcp.json'), join(w2, '.mcp.json'))
      await expect(installer.preview({ ...input, workspace: w2 })).rejects.toThrow('符号链接')
      const p2 = await installer.preview(input)
      store.run('UPDATE keys SET revoked=1 WHERE id=?', key.id)
      await expect(installer.install(p2.id)).rejects.toThrow('撤销')
    } finally {
      store.close()
    }
  })

  it('requires explicit replacement of an existing named entry', async () => {
    const { store } = await fixture(),
      workspace = await temp(),
      home = await temp()
    try {
      const key = store.saveKey(null, 'Config', ['read'], []),
        installer = new Installer(store, 'http://localhost:3210/mcp', home),
        input = {
          client: 'claude' as const,
          scope: 'workspace' as const,
          workspace,
          keyId: key.id,
          replace: false,
          gitIgnore: false,
        }
      const p = await installer.preview(input)
      await installer.install(p.id)
      const p2 = await installer.preview(input)
      expect(p2.conflict).toBe(true)
      await expect(installer.install(p2.id)).rejects.toThrow('同名')
    } finally {
      store.close()
    }
  })
})
