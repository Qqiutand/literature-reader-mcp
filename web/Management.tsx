import { useEffect, useRef, useState } from 'react'
import { api, date, download, folderPath, inFolder, permissionLabels, stateLabels, type Snapshot } from './api.ts'
import { SetGrantPicker } from './SetFolders.tsx'
import { Copy, Download, Modal } from './components.tsx'
import { FolderSelect } from './FolderSelect.tsx'
import DeleteAction from './DeleteAction.tsx'
import { BooklistPicker } from './BooklistPicker.tsx'

/** Antigravity plugin files, flattened for one copyable block. */
function antigravityFilesText(config: any): string {
  const files = (config?.files ?? {}) as Record<string, string>
  return Object.entries(files)
    .map(([path, text]) => `# ${path}\n${text}`)
    .join('\n')
}

export function SetEditor({
  state,
  set,
  onClose,
  refresh,
  notify,
  initialFolder,
}: {
  state: Snapshot
  set?: any
  onClose: () => void
  refresh: () => void
  notify: (s: string) => void
  initialFolder?: string | null
}) {
  const [name, setName] = useState(set?.name ?? ''),
    [folderId, setFolderId] = useState(set?.folder_id ?? initialFolder ?? ''),
    [selected, setSelected] = useState<string[]>(set?.documentIds ?? []),
    [busy, setBusy] = useState(false)
  const clientsWithAccess = state.keys.filter(
    (key) =>
      key.allBooks ||
      (set && key.setIds.includes(set.id)) ||
      key.folderGrants.some(
        (grant: any) =>
          folderId &&
          (grant.recursive
            ? inFolder(state.setFolders, folderId, grant.folderId)
            : folderId === grant.folderId),
      ),
  ).length
  return (
    <Modal title={set ? '编辑书单' : '创建书单'} wide onClose={onClose} className="booklist-editor">
      <div className="booklist-identity">
        <label className="booklist-name-field">
          <span className="modal-kicker">01 / 书单名称</span>
          <input
            value={name}
            autoFocus
            placeholder="例如：经典教材 · 本学期精读"
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        <div className="booklist-folder-field">
          <span className="modal-kicker">02 / 存放目录</span>
          <FolderSelect
            label="书单存放位置"
            folders={state.setFolders}
            value={folderId}
            roots={[{ id: '', name: '书单根目录（未分类）' }]}
            searchPlaceholder="搜索书单目录…"
            onChange={setFolderId}
          />
        </div>
      </div>
      <BooklistPicker state={state} selected={selected} onChange={setSelected} editing={!!set} />
      <div className="booklist-note">
        从已导入的文献中选择；Zotero
        新增内容请先在「导入文献」同步。整夹选择包含当前子文件夹，之后新增的文献需再次加入书单。
      </div>
      <footer>
        <div className="booklist-save-summary" aria-live="polite">
          <strong>已选 {selected.length} 篇</strong>
          <small>
            {clientsWithAccess
              ? `保存后，${clientsWithAccess} 个已授权客户端可访问此书单。`
              : '创建后可在「密钥与客户端」授权给 AI。'}
          </small>
        </div>
        {set && (
          <DeleteAction
            label="删除书单"
            description={
              <p>
                删除「{set.name}」及其密钥授权关系。{set.documentIds.length}{' '}
                篇原文献和附件仍在文献库，不会删除文件。
              </p>
            }
            action={() => api('/sets/' + set.id, undefined, 'DELETE')}
            onDone={() => {
              refresh()
              onClose()
              notify('书单已删除，原文献保留')
            }}
            onError={notify}
          />
        )}
        <button onClick={onClose}>取消</button>
        <button
          className="primary"
          disabled={!name.trim() || busy}
          onClick={async () => {
            setBusy(true)
            try {
              await api(
                '/sets' + (set ? '/' + set.id : ''),
                { name, documentIds: selected, folderId: folderId || null },
                set ? 'PUT' : 'POST',
              )
              refresh()
              onClose()
              notify('书单已保存')
            } catch (e) {
              notify((e as Error).message)
            } finally {
              setBusy(false)
            }
          }}
        >
          {busy ? '保存中…' : set ? '保存修改' : '创建书单'}
        </button>
      </footer>
    </Modal>
  )
}
export { SetsPage } from './SetsPage.tsx'

const directPermissionIds = ['read', 'export', 'summary', 'rename'] as const
const approvalPermissionIds = [
  'organize',
  'manage_library_folders',
  'manage_sets',
  'manage_attachments',
] as const

export function KeyEditor({
  state,
  keyData,
  onClose,
  refresh,
  notify,
}: {
  state: Snapshot
  keyData?: any
  onClose: () => void
  refresh: () => void
  notify: (s: string) => void
}) {
  const [name, setName] = useState(keyData?.name ?? ''),
    [allBooks, setAllBooks] = useState<boolean>(keyData?.allBooks ?? false),
    [permissions, setPermissions] = useState<string[]>(keyData?.permissions ?? ['read']),
    [setIds, setSetIds] = useState<string[]>(keyData?.setIds ?? []),
    [folderGrants, setFolderGrants] = useState<{ folderId: string; recursive: boolean }[]>(
      keyData?.folderGrants ?? [],
    ),
    [busy, setBusy] = useState(false)

  const togglePerm = (id: string, checked: boolean) =>
    setPermissions(checked ? [...new Set([...permissions, id])] : permissions.filter((p) => p !== id))
  const isReadOnlyPreset = permissions.length === 1 && permissions[0] === 'read'
  const isStudyPreset =
    permissions.length === 3 &&
    ['read', 'export', 'summary'].every((p) => permissions.includes(p))
  const isAllPreset = permissions.length === Object.keys(permissionLabels).length

  return (
    <Modal title={keyData ? '编辑密钥权限' : '创建访问密钥'} wide onClose={onClose} className="key-editor-modal">
      <div className="modal-body key-editor-body">
        <div className="key-editor-grid">
          <div className="key-editor-left">
            <label className="key-name-field">
              <span className="modal-kicker">01 / 密钥名称</span>
              <input
                value={name}
                autoFocus
                placeholder="例如：课程文献 · 只读权限"
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            <fieldset className="key-perms-fieldset">
              <legend>02 / 功能权限（已选 {permissions.length} 项）</legend>
              <div className="perm-presets">
                <button
                  type="button"
                  className={isReadOnlyPreset ? 'active' : ''}
                  onClick={() => setPermissions(['read'])}
                >
                  只读精读
                </button>
                <button
                  type="button"
                  className={isStudyPreset ? 'active' : ''}
                  onClick={() => setPermissions(['read', 'export', 'summary'])}
                >
                  阅读 + 导出 + 概要
                </button>
                <button
                  type="button"
                  className={isAllPreset ? 'active' : ''}
                  onClick={() => setPermissions(Object.keys(permissionLabels))}
                >
                  全部权限
                </button>
              </div>
              <div className="perm-group">
                <div className="perm-group-title">阅读与元数据（调用即生效）</div>
                {directPermissionIds.map((id) => (
                  <label key={id} className="check perm-option">
                    <input
                      type="checkbox"
                      checked={permissions.includes(id)}
                      onChange={(e) => togglePerm(id, e.target.checked)}
                    />
                    <span>{permissionLabels[id]}</span>
                  </label>
                ))}
              </div>
              <div className="perm-group">
                <div className="perm-group-title">库整理与维护（仅提交提案，需你在网页批准）</div>
                {approvalPermissionIds.map((id) => (
                  <label key={id} className="check perm-option">
                    <input
                      type="checkbox"
                      checked={permissions.includes(id)}
                      onChange={(e) => togglePerm(id, e.target.checked)}
                    />
                    <span>{permissionLabels[id]}</span>
                  </label>
                ))}
              </div>
            </fieldset>
            <p className="muted key-editor-note">
              修改权限或书单范围不会改变已有 Token；保存后客户端刷新 MCP 或新开对话即可生效。
            </p>
          </div>
          <div className="key-editor-right">
            <SetGrantPicker
              state={state}
              setIds={setIds}
              onSetIds={setSetIds}
              grants={folderGrants}
              onGrants={setFolderGrants}
              allBooks={allBooks}
              onAllBooks={setAllBooks}
              onRefresh={refresh}
              notify={notify}
            />
          </div>
        </div>
      </div>
      <footer>
        <div className="modal-footer-summary" aria-live="polite">
          <strong>{permissions.length} 项功能权限</strong>
          <small>
            {allBooks
              ? `授权全部文献（${state.documents.length} 篇）`
              : `${folderGrants.length} 个动态目录 · ${setIds.length} 份固定书单`}
          </small>
        </div>
        <button disabled={busy} onClick={onClose}>
          取消
        </button>
        <button
          className="primary"
          disabled={busy || !name.trim()}
          onClick={async () => {
            setBusy(true)
            try {
              await api(
                '/keys' + (keyData ? '/' + keyData.id : ''),
                { name, permissions, setIds, folderGrants, allBooks },
                keyData ? 'PUT' : 'POST',
              )
              refresh()
              onClose()
              notify('密钥已保存')
            } catch (e) {
              notify((e as Error).message)
            } finally {
              setBusy(false)
            }
          }}
        >
          {busy ? '保存中…' : '保存'}
        </button>
      </footer>
    </Modal>
  )
}
function ConfigurationPage({
  keyId,
  onClose,
  notify,
}: {
  keyId: string
  onClose: () => void
  notify: (s: string) => void
}) {
  const [key, setKey] = useState<any>(),
    [client, setClient] = useState('codex'),
    [chosenScope, setScope] = useState('workspace'),
    [workspace, setWorkspace] = useState(''),
    [exposure, setExposure] = useState<'direct' | 'lazy'>('direct'),
    [replace, setReplace] = useState(false),
    [gitIgnore, setGitIgnore] = useState(true),
    [preview, setPreview] = useState<any>(),
    [installed, setInstalled] = useState<any>(),
    [folders, setFolders] = useState<any>(),
    [folderLoading, setFolderLoading] = useState(false),
    [folderError, setFolderError] = useState(''),
    [busy, setBusy] = useState(false),
    previewSeq = useRef(0)
  // Antigravity only supports workspace plugins; a leftover "global" choice from another client must not leak through.
  const scope = client === 'antigravity' ? 'workspace' : chosenScope
  useEffect(() => {
    api('/keys/' + keyId + (exposure === 'lazy' ? '?exposure=lazy' : ''))
      .then(setKey)
      .catch((e) => notify(e.message))
  }, [keyId, exposure])
  useEffect(() => {
    previewSeq.current += 1
    setPreview(undefined)
  }, [client, scope, workspace, replace, gitIgnore, exposure])
  async function browseFolders(path = '') {
    setFolderLoading(true)
    setFolderError('')
    try {
      setFolders(
        await api('/workspace-folders' + (path.trim() ? '?path=' + encodeURIComponent(path.trim()) : '')),
      )
    } catch (error) {
      setFolderError((error as Error).message)
    } finally {
      setFolderLoading(false)
    }
  }
  const locations: Record<string, string> = {
    codex: scope === 'workspace' ? '.codex/config.toml' : '~/.codex/config.toml',
    claude: scope === 'workspace' ? '.mcp.json' : '~/.claude.json',
    antigravity: '.agents/plugins/literature-reader/',
    pi: scope === 'workspace' ? '.pi/mcp.json' : '~/.pi/agent/mcp.json',
  }
  return (
    <Modal title="客户端配置与安装" wide onClose={onClose} className="config-modal">
      <div className="modal-body config-modal-body">
        {key && (
          <>
            <div className="config-key-banner">
              <div className="config-key-meta">
                <span className="modal-kicker">01 / 访问凭证</span>
                <h3>{key.name}</h3>
              </div>
              <div className="config-token-row">
                <input readOnly value={key.token_secret} aria-label="访问密钥" />
                <Copy text={key.token_secret} label="复制 Token" />
              </div>
              <small className="muted">
                配置已内嵌此密钥，无需环境变量或 OAuth 登录；同一枚密钥可同时用于多个客户端。
              </small>
            </div>

            <section className="config-section">
              <div className="config-section-head">
                <span className="modal-kicker">02 / 选择客户端并复制配置</span>
                <div className="segmented client-tabs">
                  {[
                    ['codex', 'Codex'],
                    ['claude', 'Claude Code'],
                    ['antigravity', 'Antigravity'],
                    ['pi', 'pi'],
                  ].map(([k, v]) => (
                    <button key={k} className={client === k ? 'active' : ''} onClick={() => setClient(k)}>
                      {v}
                    </button>
                  ))}
                </div>
              </div>
              <div className="row config-options-row">
                <label>
                  {client === 'antigravity' ? '工具加载方式' : '安装范围'}
                  {client === 'antigravity' ? (
                    <select value={exposure} onChange={(e) => setExposure(e.target.value as 'direct' | 'lazy')}>
                      <option value="direct">直接声明（eager，一步调用）</option>
                      <option value="lazy">按需加载（lazy）</option>
                    </select>
                  ) : (
                    <select value={scope} onChange={(e) => setScope(e.target.value)}>
                      <option value="workspace">当前工作区</option>
                      <option value="global">全局</option>
                    </select>
                  )}
                </label>
                <div className="config-location">
                  <small>{client === 'antigravity' ? '插件目录（项目内）' : '目标配置文件'}</small>
                  <code>{locations[client]}</code>
                </div>
              </div>
              {client === 'antigravity' ? (
                <>
                  <p className="muted">
                    工作区插件：写入 <code>{locations.antigravity}</code> 下的{' '}
                    {Object.keys(key.configurations.antigravity?.files ?? {}).length || 3} 个文件（MCP 工具与常驻规则，默认 Agent 按 1 倍配额自动加载），Antigravity 打开该项目时自动加载，修改后下一轮对话热更新。
                  </p>
                  <pre className="config-code">{antigravityFilesText(key.configurations.antigravity)}</pre>
                  <div className="row">
                    <Copy text={antigravityFilesText(key.configurations.antigravity)} label="复制全部文件" />
                    <button
                      onClick={async () => {
                        try {
                          await download('/configuration/bundle', { keyId, exposure }, 'literature-reader-plugin.zip')
                        } catch (e) {
                          notify((e as Error).message)
                        }
                      }}
                    >
                      下载插件包（zip）
                    </button>
                  </div>
                </>
              ) : (
                <>
                  <pre className="config-code">{key.configurations[client].text}</pre>
                  <div className="row">
                    <Copy text={key.configurations[client].text} label="复制已填好的配置" />
                    <Download
                      text={key.configurations[client].text}
                      name={
                        client === 'codex' ? 'config.toml' : client === 'claude' ? '.mcp.json' : 'mcp.json'
                      }
                    />
                  </div>
                </>
              )}
              <ol className="help-steps">
                <li>在目标应用实际运行的电脑上使用这个地址。远程机器需要 SSH 隧道或相应网络连接。</li>
                <li>
                  {client === 'antigravity'
                    ? 'Antigravity 插件随项目文件夹走：把插件写进目标项目，或下载 zip 解压到项目根目录的 .agents/plugins/ 下。'
                    : '选择文件夹并预览后，服务可为你合并配置，保留其他 MCP。也可以手动复制上面的配置。'}
                </li>
                <li>
                  {client === 'codex'
                    ? '信任项目后，在 Codex 中开启新会话并用 /mcp 检查连接。'
                    : client === 'claude'
                      ? '在项目中重新打开 Claude Code，按提示信任 MCP，并用 /mcp 检查。'
                      : client === 'pi'
                        ? '项目需已被 pi 信任，才会读取 .pi/mcp.json；用 pi mcp list 或会话中的 /mcp 检查连接。'
                        : '在 Antigravity 中打开该项目文件夹，插件会自动加载；工具直接出现在模型的原生工具列表中，是否生效看新会话。'}
                </li>
              </ol>
            </section>

            <section className="config-section">
              <div className="config-section-head">
                <span className="modal-kicker">03 / 一键写入本地工作区配置</span>
              </div>
              <p className="muted">
                写入的是运行本服务的电脑上的文件夹，不是远程浏览器所在电脑。服务不会替客户端跳过信任或立即修改已有会话。
                {client === 'antigravity' && ' Antigravity 只支持工作区插件安装，因此不提供全局选项。'}
              </p>
            {scope === 'workspace' && (
              <label>
                工作区完整路径
                <div className="row">
                  <input
                    value={workspace}
                    placeholder="选择文件夹，或粘贴工作区完整路径"
                    onChange={(e) => setWorkspace(e.target.value)}
                  />
                  <button disabled={folderLoading} onClick={() => browseFolders(workspace)}>
                    {folderLoading ? '正在读取…' : '选择文件夹'}
                  </button>
                </div>
              </label>
            )}
            {folderError && scope === 'workspace' && (
              <div role="alert" className="warning">
                {folderError}
                <button disabled={folderLoading} onClick={() => browseFolders()}>
                  从主目录选择
                </button>
              </div>
            )}
            {folders && scope === 'workspace' && (
              <div
                className="folder-browser"
                role="region"
                aria-label="工作区文件夹"
                aria-busy={folderLoading}
              >
                <p className="muted">
                  点击文件夹进入下一层，找到项目目录后点击「选择此文件夹」。此步骤不会写入配置。
                </p>
                <div className="row spread">
                  <code>{folders.path}</code>
                  <button
                    disabled={folderLoading}
                    onClick={() => {
                      setWorkspace(folders.path)
                      setFolders(undefined)
                    }}
                  >
                    选择此文件夹
                  </button>
                </div>
                <div className="row">
                  <button
                    disabled={folderLoading || folders.path === folders.parent}
                    onClick={() => browseFolders(folders.parent)}
                  >
                    ↑ 上一级
                  </button>
                  <button disabled={folderLoading} onClick={() => browseFolders()}>
                    主目录
                  </button>
                  <button disabled={folderLoading} onClick={() => setFolders(undefined)}>
                    收起
                  </button>
                </div>
                {folders.folders.map((f: any) => (
                  <button key={f.path} disabled={folderLoading} onClick={() => browseFolders(f.path)}>
                    ▸ {f.name}
                  </button>
                ))}
                {!folders.folders.length && (
                  <p className="muted">没有可浏览的子文件夹，可以直接选择当前文件夹。</p>
                )}
              </div>
            )}
            <label className="check">
              <input type="checkbox" checked={replace} onChange={(e) => setReplace(e.target.checked)} />
              允许替换同名 MCP 条目（不会覆盖其他 MCP）
            </label>
            {scope === 'workspace' && (
              <label className="check">
                <input type="checkbox" checked={gitIgnore} onChange={(e) => setGitIgnore(e.target.checked)} />
                添加到本地 Git 忽略规则，避免提交密钥
              </label>
            )}
            <button
              disabled={busy || (scope === 'workspace' && !workspace)}
              onClick={async () => {
                setBusy(true)
                const seq = ++previewSeq.current
                try {
                  const result = await api('/configuration/preview', {
                    client,
                    scope,
                    workspace,
                    keyId,
                    replace,
                    gitIgnore,
                    exposure,
                  })
                  // Options changed while waiting: discard the stale preview instead of showing mismatched files.
                  if (seq === previewSeq.current) setPreview(result)
                } catch (e) {
                  notify((e as Error).message)
                } finally {
                  setBusy(false)
                }
              }}
            >
              预览将写入的配置
            </button>
            {preview && (
              <div className="install-preview">
                <h4>目标：{preview.path}</h4>
                {preview.conflict && (
                  <p className="warning">
                    {preview.files ? '插件目录中已有同名文件，勾选替换后会覆盖。' : '检测到同名 MCP，请检查替换内容。'}
                  </p>
                )}
                <p className="muted">{preview.notice}</p>
                {gitIgnore && scope === 'workspace' && !preview.ignoredLocally && (
                  <p className="warning">该文件夹未检测到普通 Git 仓库；请自行避免提交带密钥的配置。</p>
                )}
                {preview.files ? (
                  <>
                    {preview.files.map((file: any) => (
                      <details key={file.relative} open={file.relative === 'mcp_config.json'}>
                        <summary>
                          {file.relative} {file.before !== null && '（已存在，将被替换）'}
                        </summary>
                        <pre>{file.after}</pre>
                      </details>
                    ))}
                    {preview.removedFiles?.map((rel: string) => (
                      <p key={rel} className="muted">
                        将自动备份并移除旧版遗留文件：<code>{rel}</code>
                      </p>
                    ))}
                  </>
                ) : (
                  <>
                    <details>
                      <summary>现有内容</summary>
                      <pre>{preview.before ?? '文件不存在，将新建'}</pre>
                    </details>
                    <details open>
                      <summary>写入后的完整内容</summary>
                      <pre>{preview.after}</pre>
                    </details>
                  </>
                )}
                <button
                  className="primary"
                  disabled={busy || (preview.conflict && !replace)}
                  onClick={async () => {
                    setBusy(true)
                    try {
                      setInstalled(await api('/configuration/install', { previewId: preview.id }))
                      setPreview(undefined)
                      notify('配置已写入，请在客户端刷新 MCP')
                    } catch (e) {
                      // Expired, already-used or conflicting previews cannot be retried; force a fresh preview.
                      setPreview(undefined)
                      notify((e as Error).message + '（请重新点击「预览将写入的配置」）')
                    } finally {
                      setBusy(false)
                    }
                  }}
                >
                  确认写入配置
                </button>
              </div>
            )}
            {installed && (
              <div className="notice">
                <p>已写入：{installed.path}</p>
                {installed.backup && <p>备份：{installed.backup}</p>}
                <button
                  onClick={async () => {
                    try {
                      await api('/configuration/undo', { undoId: installed.undoId })
                      setInstalled(undefined)
                      notify('已撤销本次安装')
                    } catch (e) {
                      notify((e as Error).message)
                    }
                  }}
                >
                  撤销本次安装
                </button>
              </div>
            )}
            </section>
          </>
        )}
      </div>
    </Modal>
  )
}
const KEYS_VIEW_KEY = 'literature-reader:keys-view:v1'

function readKeysView(): 'grid' | 'ledger' {
  try {
    return localStorage.getItem(KEYS_VIEW_KEY) === 'ledger' ? 'ledger' : 'grid'
  } catch {
    return 'grid'
  }
}

const shortPermissionLabels: Record<string, string> = {
  read: '读取',
  export: '导出原文',
  rename: '改标题',
  summary: '概要',
  organize: '整理分类(需确认)',
  manage_library_folders: '清理空目录(需确认)',
  manage_sets: '管理书单(需确认)',
  manage_attachments: '管理附件(需确认)',
}

export function KeysPage({
  state,
  refresh,
  notify,
  openSet,
}: {
  state: Snapshot
  refresh: () => void
  notify: (s: string) => void
  openSet?: (setId: string) => void
}) {
  const [editing, setEditing] = useState<any>(),
    [config, setConfig] = useState<string>(),
    [revoking, setRevoking] = useState<any>(),
    [layout, setLayout] = useState<'grid' | 'ledger'>(readKeysView)

  function switchLayout(next: 'grid' | 'ledger') {
    setLayout(next)
    try {
      localStorage.setItem(KEYS_VIEW_KEY, next)
    } catch {
      // Ignore storage failures.
    }
  }

  function formatPerms(perms: string[]): string {
    if (perms.length === 1 && perms[0] === 'read') return '只读'
    return perms.map((p) => shortPermissionLabels[p] ?? permissionLabels[p] ?? p).join(' / ')
  }

  function renderScope(k: any) {
    if (k.allBooks) {
      return <span className="key-scope-emphasis">全部文献（含后续导入）</span>
    }
    const grantedSets = (k.effectiveSetIds as string[])
      .map((id) => state.sets.find((s) => s.id === id))
      .filter(Boolean)
    const folders = (k.folderGrants ?? []).map(
      (g: any) =>
        folderPath(state.setFolders, g.folderId) + (g.recursive ? '（含子目录）' : '（仅本层）'),
    )
    if (!grantedSets.length && !folders.length) {
      return <span className="muted">尚未关联书单</span>
    }
    return (
      <>
        {grantedSets.length > 0 && (
          <span>
            书单{' '}
            {grantedSets.map((s: any, idx: number) => (
              <span key={s.id}>
                {idx > 0 && '、'}
                {openSet ? (
                  <button
                    type="button"
                    className="swiss-link-accent"
                    onClick={() => openSet(s.id)}
                  >
                    「{s.name}」
                  </button>
                ) : (
                  <span>「{s.name}」</span>
                )}
              </span>
            ))}
          </span>
        )}
        {folders.length > 0 && (
          <span>
            {grantedSets.length > 0 ? ' · ' : ''}动态目录：{folders.join('、')}
          </span>
        )}
      </>
    )
  }

  return (
    <>
      <div className="page-scroll">
        <div className="section-intro keys-intro">
          <div>
            <p>
              每枚密钥按课程或课题隔离 AI 视野；点「配置客户端」复制或写入 Codex / Claude / Antigravity 配置。
            </p>
          </div>
          <div className="row keys-intro-actions">
            <span className="sets-count-meta">{state.keys.length} KEYS</span>
            <div className="segmented" role="group" aria-label="密钥视图切换">
              <button
                type="button"
                className={layout === 'grid' ? 'active' : ''}
                onClick={() => switchLayout('grid')}
              >
                双列
              </button>
              <button
                type="button"
                className={layout === 'ledger' ? 'active' : ''}
                onClick={() => switchLayout('ledger')}
              >
                清册
              </button>
            </div>
            <button className="primary" onClick={() => setEditing({})}>
              ＋ 创建密钥
            </button>
          </div>
        </div>
        {state.keys.length > 0 ? (
          <div className={layout === 'grid' ? 'keys-swiss-grid' : 'keys-swiss-ledger'}>
            {state.keys.map((k) => (
              <article className={'key-swiss-entry ' + layout} key={k.id}>
                <div className="key-swiss-main">
                  <div className="key-swiss-head">
                    <h3>{k.name}</h3>
                  </div>
                  <div className="key-swiss-meta">
                    <span className="key-meta-segment">
                      <span className="key-meta-label">范围：</span>
                      {renderScope(k)}
                    </span>
                    <span className="key-meta-sep" aria-hidden="true">
                      ·
                    </span>
                    <span className="key-meta-segment">
                      <span className="key-meta-label">权限：</span>
                      <span>{formatPerms(k.permissions)}</span>
                    </span>
                  </div>
                </div>
                <div className="key-swiss-actions">
                  <button className="primary" onClick={() => setConfig(k.id)}>
                    配置客户端
                  </button>
                  <button type="button" className="swiss-link" onClick={() => setEditing(k)}>
                    编辑授权
                  </button>
                  <button
                    type="button"
                    className="swiss-link key-revoke-link"
                    onClick={() => setRevoking(k)}
                  >
                    撤销
                  </button>
                </div>
              </article>
            ))}
          </div>
        ) : (
          <div className="empty-state">
            <h2>尚未创建密钥</h2>
            <p>为不同课程或工作区分配不同书单，或为文献整理开放有限的写入权限。</p>
            <button className="primary" onClick={() => setEditing({})}>
              ＋ 创建密钥
            </button>
          </div>
        )}
      </div>
      {editing && (
        <KeyEditor
          state={state}
          keyData={editing.id ? editing : undefined}
          onClose={() => setEditing(undefined)}
          refresh={refresh}
          notify={notify}
        />
      )}{' '}
      {config && <ConfigurationPage keyId={config} onClose={() => setConfig(undefined)} notify={notify} />}{' '}
      {revoking && (
        <Modal title="撤销访问密钥" onClose={() => setRevoking(undefined)}>
          <div className="modal-body">
            <p>撤销「{revoking.name}」后，使用此密钥的客户端将无法继续访问。书单和文献不会删除。</p>
          </div>
          <footer>
            <button onClick={() => setRevoking(undefined)}>取消</button>
            <button
              className="danger"
              onClick={async () => {
                try {
                  await api('/keys/' + revoking.id, undefined, 'DELETE')
                  refresh()
                  setRevoking(undefined)
                } catch (e) {
                  notify((e as Error).message)
                }
              }}
            >
              确认撤销
            </button>
          </footer>
        </Modal>
      )}
    </>
  )
}
export function Approvals({
  state,
  refresh,
  notify,
}: {
  state: Snapshot
  refresh: () => void
  notify: (s: string) => void
}) {
  const [busy, setBusy] = useState<string>(),
    [archived, setArchived] = useState(false)
  const visible = state.proposals.filter((p) => Boolean(p.archivedAt) === archived)
  return (
    <div className="page-scroll">
      <div className="section-intro">
        <h2>确认 AI 管理方案</h2>
        <p>
          下面完整列出分类、书单或附件的变更。确认执行整份方案；拒绝不修改内容。书单变更会影响引用它的所有密钥，具体范围以清单为准。
        </p>
      </div>
      <div className="segmented" aria-label="方案列表">
        <button className={!archived ? 'active' : ''} onClick={() => setArchived(false)}>
          未归档 ({state.proposals.filter((p) => !p.archivedAt).length})
        </button>
        <button className={archived ? 'active' : ''} onClick={() => setArchived(true)}>
          已归档 ({state.proposals.filter((p) => p.archivedAt).length})
        </button>
      </div>
      <p className="muted">
        已执行或已拒绝的方案可以归档。归档只整理记录，不撤销操作；之后仍可查看和移回主列表。
      </p>
      {visible.length ? (
        visible.map((p) => (
          <article className="card proposal" key={p.id} id={p.id}>
            <div className="row spread">
              <h3>
                {p.keyName} ·{' '}
                {p.category === 'sets'
                  ? '书单管理'
                  : p.category === 'attachments'
                    ? '附件管理'
                    : p.category === 'folder_cleanup'
                      ? '空目录清理'
                      : '文献分类'}{' '}
                · {p.operations.length} 项操作
              </h3>
              <span className={'badge ' + (p.status === 'pending' ? 'queued' : 'ready')}>
                {p.status === 'pending' ? '待确认' : p.status === 'executed' ? '已执行' : '已拒绝'}
              </span>
            </div>
            <small>{date(p.createdAt)}</small>
            {p.archivedAt && <small> · 归档于 {date(p.archivedAt)}</small>}
            {p.reason && <p>{p.reason}</p>}
            <ol>
              {p.lines.map((line: string, i: number) => (
                <li key={i}>{line}</li>
              ))}
            </ol>
            {p.category === 'folder_cleanup' && (
              <p className="danger-text">
                只删除以上明确列出的空分类；确认时再次检查，出现文献或未列出的子分类会拒绝整批执行。不删除文献、附件或书单。
              </p>
            )}
            {p.status === 'pending' && (
              <div className="row">
                <button
                  disabled={!!busy}
                  onClick={async () => {
                    setBusy(p.id)
                    try {
                      await api('/proposals/' + p.id + '/decision', { approve: false })
                      refresh()
                    } catch (e) {
                      notify((e as Error).message)
                    } finally {
                      setBusy(undefined)
                    }
                  }}
                >
                  拒绝方案
                </button>
                <button
                  className={p.category === 'folder_cleanup' ? 'danger' : 'primary'}
                  disabled={!!busy || p.expiresAt < Date.now()}
                  onClick={async () => {
                    setBusy(p.id)
                    try {
                      await api('/proposals/' + p.id + '/decision', { approve: true })
                      refresh()
                      notify('已按批准的方案完成操作')
                    } catch (e) {
                      notify((e as Error).message)
                    } finally {
                      setBusy(undefined)
                    }
                  }}
                >
                  确认执行以上 {p.operations.length} 项操作
                </button>
              </div>
            )}
            {p.expiresAt < Date.now() && p.status === 'pending' && (
              <p className="warning">方案已过期，请让 AI 重新生成。</p>
            )}
            {(p.status === 'executed' || p.status === 'rejected') && (
              <button
                disabled={!!busy}
                onClick={async () => {
                  setBusy(p.id)
                  try {
                    await api('/proposals/' + p.id + '/archive', { archived: !p.archivedAt })
                    refresh()
                    notify(
                      p.archivedAt ? '方案已移回主列表，不会重新执行' : '方案已归档，可在「已归档」中查看',
                    )
                  } catch (error) {
                    notify((error as Error).message)
                  } finally {
                    setBusy(undefined)
                  }
                }}
              >
                {p.archivedAt ? '移回主列表' : '归档'}
              </button>
            )}
          </article>
        ))
      ) : (
        <div className="empty-state">
          <h2>{archived ? '没有已归档的方案' : '没有未归档的方案'}</h2>
          <p>
            {archived
              ? '归档后的方案会保留完整操作记录。'
              : 'AI 提交管理方案后，会在这里逐项列出。历史记录可在「已归档」中查看。'}
          </p>
        </div>
      )}
    </div>
  )
}
export function Jobs({
  state,
  refresh,
  notify,
}: {
  state: Snapshot
  refresh: () => void
  notify: (s: string) => void
}) {
  return (
    <div className="page-scroll">
      <div className="section-intro">
        <h2>后台导入队列</h2>
        <p>PDF 逐本串行处理；EPUB 独立解析。已保存的任务不依赖浏览器页面。</p>
      </div>
      {!state.jobs.length && <p className="empty-inline">暂无导入任务</p>}
      {[...state.jobs].reverse().map((j) => (
        <article className="job-row" key={j.id}>
          <span className={'file-icon ' + j.format}>{j.format === 'pdf' ? 'P' : 'E'}</span>
          <div>
            <strong>{state.documents.find((d) => d.id === j.documentId)?.title}</strong>
            <p>
              {j.stage}
              {j.totalParts > 0 ? ` · 已完成 ${j.completedParts}/${j.totalParts} 段` : ''}
            </p>
            {j.error && <p className="error">{j.error}</p>}
          </div>
          <span className={'badge ' + j.state}>{stateLabels[j.state]}</span>
          {['failed', 'paused'].includes(j.state) && (
            <button
              onClick={async () => {
                if (
                  j.stage === '提交状态不确定' &&
                  !window.confirm('上游提交结果不确定，重试可能重复解析或计费。已检查 MinerU，确认重新提交？')
                )
                  return
                try {
                  await api('/jobs/' + j.id + '/retry', { allowResubmit: j.stage === '提交状态不确定' })
                  refresh()
                } catch (e) {
                  notify((e as Error).message)
                }
              }}
            >
              重试／继续
            </button>
          )}
        </article>
      ))}
    </div>
  )
}
export function Settings({ notify }: { notify: (s: string) => void }) {
  const [settings, setSettings] = useState<any>(),
    [zotero, setZotero] = useState<{ port: number; storageDir: string; effectiveStorageDir?: string }>(),
    [service, setService] = useState<{
      currentPort: number
      configuredPort: number
      allowedHosts?: string[]
      mcpEndpoint: string
    }>(),
    [servicePortInput, setServicePortInput] = useState('3210'),
    [allowedHostsInput, setAllowedHostsInput] = useState(''),
    [zoteroPortInput, setZoteroPortInput] = useState('23120'),
    [storage, setStorage] = useState<any>(),
    [busy, setBusy] = useState<'' | 'service' | 'zotero' | 'mineru'>('')
  useEffect(() => {
    api('/storage')
      .then(setStorage)
      .catch((e) => notify(e.message))
    api('/settings')
      .then((r) => {
        setSettings(r.mineru)
        if (r.zotero) {
          setZotero(r.zotero)
          setZoteroPortInput(String(r.zotero.port ?? 23120))
        }
        if (r.service) {
          setService(r.service)
          setServicePortInput(String(r.service.configuredPort ?? r.service.currentPort ?? 3210))
          setAllowedHostsInput((r.service.allowedHosts ?? []).join(', '))
        }
      })
      .catch((e) => notify(e.message))
  }, [])
  const set = (k: string, v: any) => setSettings({ ...settings, [k]: v })
  return (
    <div className="page-scroll settings-page">
      <div className="section-intro">
        <h2>系统设置</h2>
        <p>管理本机服务端口、Zotero 本地 MCP 同步接入、MinerU 云端 PDF 解析与数据存储目录。</p>
      </div>

      <div className="settings-grid">
        {service && (
          <form
            className="settings-section"
            onSubmit={async (e) => {
              e.preventDefault()
              const port = Number(servicePortInput)
              if (!Number.isInteger(port) || port < 1 || port > 65535) {
                notify('服务端口必须为 1–65535 的整数')
                return
              }
              const allowedHosts = allowedHostsInput
                .split(',')
                .map((h) => h.trim().toLowerCase())
                .filter(Boolean)
              setBusy('service')
              try {
                await api('/settings', { service: { port, allowedHosts } }, 'PUT')
                setService({ ...service, configuredPort: port, allowedHosts })
                notify(
                  port === service.currentPort
                    ? '服务设置与授权域名已保存（立即生效）'
                    : `已保存设置，端口 ${port} 将在下次重启服务后生效`,
                )
              } catch (err) {
                notify((err as Error).message)
              } finally {
                setBusy('')
              }
            }}
          >
            <div className="settings-section-head">
              <span className="modal-kicker">01 / SERVICE & PORT</span>
              <h3>本地服务与监听端口</h3>
            </div>
            <div className="settings-kv">
              <div>
                <span>当前管理页面</span>
                <code>http://127.0.0.1:{service.currentPort}</code>
              </div>
              <div>
                <span>当前 MCP 端点</span>
                <code>{service.mcpEndpoint}</code>
              </div>
            </div>
            <div className="row settings-port-row">
              <label>
                本服务监听端口（1–65535）
                <input
                  type="number"
                  min={1}
                  max={65535}
                  value={servicePortInput}
                  onChange={(e) => setServicePortInput(e.target.value)}
                />
              </label>
              <button className="primary" disabled={busy !== ''}>
                {busy === 'service' ? '保存中…' : '保存服务设置'}
              </button>
            </div>
            <label>
              允许的远程隧道域名（可选，如 Tailscale Serve 域名，多个用逗号分隔）
              <input
                value={allowedHostsInput}
                placeholder="例如：my-device.tailnet-name.ts.net"
                onChange={(e) => setAllowedHostsInput(e.target.value)}
              />
            </label>
            <small className="muted">
              仅监听本机 <code>127.0.0.1</code>。修改后写入数据目录，下次重启服务生效（若启动命令显式传了{' '}
              <code>--port</code> 或环境变量 <code>LITERATURE_READER_PORT</code>，以命令行/环境变量优先）。
              {service.configuredPort !== service.currentPort &&
                ` 当前运行在 ${service.currentPort}，下次启动将使用 ${service.configuredPort}。`}
            </small>
          </form>
        )}

        {zotero && (
          <form
            className="settings-section"
            onSubmit={async (e) => {
              e.preventDefault()
              const port = Number(zoteroPortInput)
              if (!Number.isInteger(port) || port < 1 || port > 65535) {
                notify('Zotero MCP 端口必须为 1–65535 的整数')
                return
              }
              setBusy('zotero')
              try {
                await api('/settings', { zotero: { port, storageDir: zotero.storageDir.trim() } }, 'PUT')
                setZotero({ ...zotero, port })
                notify(`Zotero MCP 设置已保存（127.0.0.1:${port}/mcp），立即生效`)
              } catch (err) {
                notify((err as Error).message)
              } finally {
                setBusy('')
              }
            }}
          >
            <div className="settings-section-head">
              <span className="modal-kicker">02 / ZOTERO MCP</span>
              <h3>Zotero 增量同步（本地 MCP 插件）</h3>
            </div>
            <div className="settings-callout">
              <p>
                <strong>使用的 Zotero MCP：</strong>通过 Zotero 桌面端安装的{' '}
                <strong>本地 Streamable HTTP MCP 插件</strong>（JSON-RPC 2.0，默认端点{' '}
                <code>http://127.0.0.1:{zotero.port}/mcp</code>，如 <code>zotero-mcp</code> / Zotero Local MCP
                Server 插件）读取个人文献库。
              </p>
              <p className="muted">
                实际调用工具：<code>get_collections</code>（分类目录树）、<code>search_library</code>（条目清单）、
                <code>get_item_details</code>（元数据与附件信息）；附件原文件直接从本机 Zotero <code>storage</code>{' '}
                目录读取并同步到独立根分类（默认「Zotero 文献」）。
              </p>
            </div>
            <div className="row settings-port-row">
              <label>
                Zotero MCP 监听端口（默认 23120）
                <input
                  type="number"
                  min={1}
                  max={65535}
                  value={zoteroPortInput}
                  onChange={(e) => setZoteroPortInput(e.target.value)}
                />
              </label>
              <button className="primary" disabled={busy !== ''}>
                {busy === 'zotero' ? '保存中…' : '保存 Zotero 设置'}
              </button>
            </div>
            <label>
              Zotero storage 附件目录（留空则使用默认路径）
              <input
                value={zotero.storageDir}
                placeholder={zotero.effectiveStorageDir || '~/Zotero/storage'}
                onChange={(e) => setZotero({ ...zotero, storageDir: e.target.value })}
              />
            </label>
            <small className="muted">
              当前将连接 <code>http://127.0.0.1:{Number(zoteroPortInput) || zotero.port}/mcp</code>，保存后下一次点击「检查增量」立即生效，无需重启。
            </small>
          </form>
        )}

        {settings && (
          <form
            className="settings-section settings-form"
            onSubmit={async (e) => {
              e.preventDefault()
              setBusy('mineru')
              try {
                await api('/settings', { mineru: settings }, 'PUT')
                notify('MinerU 解析设置已保存，队列将按设置继续')
              } catch (e) {
                notify((e as Error).message)
              } finally {
                setBusy('')
              }
            }}
          >
            <div className="settings-section-head">
              <span className="modal-kicker">03 / MINERU PARSER</span>
              <h3>PDF 解析服务（MinerU 云端 v4）</h3>
            </div>
            <p className="muted">PDF 通过 MinerU 云端 v4 API 解析结构与公式；EPUB 在本机直接解析，无需密钥。</p>
            <label>
              MinerU 服务地址
              <input type="url" value={settings.baseUrl} onChange={(e) => set('baseUrl', e.target.value)} />
            </label>
            <label>
              MinerU Token
              <input
                value={settings.token}
                autoComplete="off"
                onChange={(e) => set('token', e.target.value)}
                placeholder="填写 MinerU API Token"
              />
            </label>
            <div className="row">
              <label>
                模型
                <select value={settings.model} onChange={(e) => set('model', e.target.value)}>
                  <option value="vlm">vlm</option>
                  <option value="pipeline">pipeline</option>
                </select>
              </label>
              <label>
                语言
                <input value={settings.language} onChange={(e) => set('language', e.target.value)} />
              </label>
              <label>
                每段页数
                <input
                  type="number"
                  min={1}
                  max={200}
                  value={settings.pagesPerTask}
                  onChange={(e) => set('pagesPerTask', Number(e.target.value))}
                />
              </label>
            </div>
            <p className="muted">
              大 PDF 自动拆分，默认每段 180 页；各段依次提交，原始页码会保留。
            </p>
            <div className="settings-checks">
              {[
                ['ocr', '启用 OCR'],
                ['tables', '识别表格'],
                ['formulas', '识别公式'],
                ['paused', '暂停 PDF 队列（当前请求结束后暂停）'],
              ].map(([k, v]) => (
                <label className="check" key={k}>
                  <input type="checkbox" checked={settings[k]} onChange={(e) => set(k, e.target.checked)} />
                  {v}
                </label>
              ))}
            </div>
            <button className="primary" disabled={busy !== ''}>
              {busy === 'mineru' ? '保存中…' : '保存解析设置'}
            </button>
          </form>
        )}

        {storage && (
          <div className="settings-section storage-info">
            <div className="settings-section-head">
              <span className="modal-kicker">04 / STORAGE</span>
              <h3>数据与文件保存位置</h3>
            </div>
            <p className="muted">书库数据库、原文件、封面缓存、解析结果和附件均保存在固定目录，不写入代码仓库。</p>
            <label>
              数据目录
              <input readOnly value={storage.dataDir} />
            </label>
            <label>
              原文与 PDF/EPUB 原件
              <input readOnly value={storage.originalsDir} />
            </label>
            <label>
              笔记与图片附件
              <input readOnly value={storage.attachmentsDir} />
            </label>
            <small className="muted">启动时可用 <code>--data-dir</code> 指定其他绝对路径。</small>
          </div>
        )}
      </div>
    </div>
  )
}
