import { useEffect, useState } from 'react'
import { api } from './api.ts'

export function ZoteroSyncPanel({ onRefresh }: { onRefresh: () => void }) {
  const [status, setStatus] = useState<any>(),
    [preview, setPreview] = useState<any>(),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [cloud, setCloud] = useState(false),
    [result, setResult] = useState<any>()
  useEffect(() => {
    void api('/zotero/status')
      .then(setStatus)
      .catch((e) => setError(e.message))
  }, [])
  async function inspect() {
    setBusy(true)
    setError('')
    setResult(undefined)
    setPreview(undefined)
    try {
      setPreview(await api('/zotero/preview', {}))
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  async function sync() {
    setBusy(true)
    setError('')
    try {
      const report = await api('/zotero/sync', { previewId: preview.previewId, allowCloud: cloud })
      setResult(report)
      setPreview(undefined)
      onRefresh()
      setStatus(await api('/zotero/status'))
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className="zotero-sync-panel" aria-label="Zotero 增量同步">
      <div className="zotero-sync-head">
        <div>
          <h3>Zotero 本地 MCP 增量同步</h3>
          <p className="muted">
            通过 Zotero 本地 Streamable HTTP MCP 插件拉取目录和条目，同步至「{status?.scope || 'Zotero 文献'}」，原分类层级与本地书单互不干扰。
          </p>
        </div>
        <button className="primary" disabled={busy || status?.busy} onClick={inspect}>
          {busy ? '正在检查…' : '检查增量'}
        </button>
      </div>
      {status?.mcpEndpoint && (
        <div className="zotero-endpoint-strip">
          <span>
            MCP 端点：<code>{status.mcpEndpoint}</code>
          </span>
          <span>
            附件目录：<code>{status.storageDir}</code>
          </span>
          <small className="muted">可在「系统设置」调整端口与目录</small>
        </div>
      )}
      {status?.busy && <p role="status">后台正在同步，完成后重新打开此窗口查看结果。</p>}
      {preview && (
        <div>
          <p role="status">
            {preview.summary.items} 个来源条目 · 新增 {preview.summary.newFiles} 份文件 · 已有{' '}
            {preview.summary.existingFiles} 份文件
          </p>
          <p>
            新增分类 {preview.summary.newCollections} 个，分类名称或层级变化{' '}
            {preview.summary.changedCollections} 个，来源消失 {preview.summary.missingSourceItems} 个。
          </p>
          <ul>
            {preview.policy.map((s: string) => (
              <li key={s}>{s}</li>
            ))}
          </ul>
          <details>
            <summary>查看 Zotero 分类（{preview.collections.length}）</summary>
            <ul>
              {preview.collections.map((c: any) => (
                <li key={c.key}>{c.name}</li>
              ))}
            </ul>
          </details>
          <details>
            <summary>查看跳过或需处理的附件（{preview.issues.length}）</summary>
            <ul>
              {preview.issues.map((i: any, n: number) => (
                <li key={n}>
                  {i.title}
                  {i.file ? ' / ' + i.file : ''}：{i.reason}
                </li>
              ))}
            </ul>
          </details>
          {preview.summary.newPdf > 0 && (
            <label className="check">
              <input type="checkbox" checked={cloud} onChange={(e) => setCloud(e.target.checked)} />
              使用现有 MinerU 云端解析新增的 {preview.summary.newPdf} 份 PDF（约{' '}
              {(preview.summary.bytes / 1024 ** 2).toFixed(0)} MiB）
            </label>
          )}
          <button
            className="primary"
            disabled={busy || (preview.summary.newPdf > 0 && !cloud)}
            onClick={sync}
          >
            同步 Zotero 文献
          </button>
        </div>
      )}
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {(result || status?.lastReport) && (
        <div>
          <p>
            最近同步：新增 {(result || status.lastReport).received} 份，复用{' '}
            {(result || status.lastReport).reused} 份。解析在「导入任务」中继续。
          </p>
          <details>
            <summary>最近同步报告</summary>
            <p>
              分类关联更新 {(result || status.lastReport).updated} 份；文件版本变化{' '}
              {(result || status.lastReport).previousVersions?.length ?? 0} 份；来源消失{' '}
              {(result || status.lastReport).sourceMissing?.length ?? 0} 个。旧文件均保留。
            </p>
            <ul>
              {(result || status.lastReport).issues.map((i: any, n: number) => (
                <li key={n}>
                  {i.title}
                  {i.file ? ' / ' + i.file : ''}：{i.reason}
                </li>
              ))}
            </ul>
          </details>
        </div>
      )}
      <p className="muted">
        以后只在 Zotero
        改标题和分类；同步不会为这些改动重新解析。替换文件会保存为新版本，旧文件不删除。其他来源的相同文件暂时跳过，避免混入原书库。
      </p>
    </section>
  )
}
