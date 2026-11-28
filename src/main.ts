#!/usr/bin/env node
import { resolve, join } from 'node:path'
import { homedir } from 'node:os'
import { mkdir, open, readFile, unlink } from 'node:fs/promises'
import { createApp } from './server.ts'
import { validateDataDirectory } from './data-directory.ts'

const args = process.argv.slice(2)
if (args.includes('--help')) {
  console.log(
    'Literature Reader\n  pnpm start -- --port 3210 --data-dir /path/to/library\n仅监听 127.0.0.1。数据默认存放 ~/.local/share/literature-reader。',
  )
  process.exit(0)
}
const arg = (name: string, fallback: string) => {
  const i = args.indexOf(name)
  return i < 0 ? fallback : (args[i + 1] ?? fallback)
}
const hasExplicitPort = args.includes('--port') || Boolean(process.env.LITERATURE_READER_PORT)
const dataDir = await validateDataDirectory(
  arg(
    '--data-dir',
    process.env.LITERATURE_READER_DATA_DIR ?? join(homedir(), '.local/share/literature-reader'),
  ),
)
await mkdir(dataDir, { recursive: true, mode: 0o700 })
let savedPort: number | undefined
if (!hasExplicitPort) {
  try {
    const raw = JSON.parse(await readFile(join(dataDir, 'service-port.json'), 'utf8'))
    if (Number.isInteger(raw?.port) && raw.port >= 1 && raw.port <= 65535) savedPort = raw.port
  } catch {
    // Use default port when no persisted config exists.
  }
}
const port = Number(arg('--port', process.env.LITERATURE_READER_PORT ?? String(savedPort ?? 3210)))
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('端口必须为 1–65535')
const lockPath = join(dataDir, 'service.lock')
async function acquire() {
  try {
    const f = await open(lockPath, 'wx', 0o600)
    await f.writeFile(String(process.pid))
    await f.close()
  } catch (e) {
    if ((e as any).code !== 'EEXIST') throw e
    const pid = Number(await readFile(lockPath, 'utf8'))
    try {
      process.kill(pid, 0)
      throw new Error(
        `此文献库已有服务运行\nPID：${pid}\n管理页面：http://127.0.0.1:${port}\nMCP 地址：http://127.0.0.1:${port}/mcp\n关闭命令：kill ${pid}`,
      )
    } catch (check) {
      if ((check as any).code !== 'ESRCH') throw check
    }
    await unlink(lockPath)
    await acquire()
  }
}
try {
  await acquire()
} catch (error) {
  console.error((error as Error).message)
  console.error('如果已打开管理页面，无需重复启动。')
  process.exit(1)
}
let app: Awaited<ReturnType<typeof createApp>> | undefined
try {
  app = await createApp({ dataDir, port })
  const server = app.app.listen(port, '127.0.0.1', () =>
    console.log(
      `Literature Reader 已启动\n管理页面：http://127.0.0.1:${port}\nMCP 地址：http://127.0.0.1:${port}/mcp\n数据目录：${dataDir}`,
    ),
  )
  server.on('error', async () => {
    console.error('启动失败：端口不可用')
    await app!.close()
    await unlink(lockPath).catch(() => {})
    process.exitCode = 1
  })
  let closing = false
  const close = async () => {
    if (closing) return
    closing = true
    server.close()
    server.closeAllConnections()
    await app!.close()
    await unlink(lockPath).catch(() => {})
  }
  process.once('SIGINT', close)
  process.once('SIGTERM', close)
} catch (e) {
  await app?.close()
  await unlink(lockPath).catch(() => {})
  throw e
}
