import { useEffect, useState } from 'react'
import { api, uploadAttachment, stateLabels, date } from './api.ts'
import NoteMarkdown from './Markdown.tsx'
import { StructuredBlockBody, handleStructuredCopy } from './StructuredBlock.tsx'
import AutoContinue from './AutoContinue.tsx'
import DeleteAction from './DeleteAction.tsx'

export default function Attachments({
  documentId,
  notify,
}: {
  documentId: string
  notify: (s: string) => void
}) {
  const [items, setItems] = useState<any[]>([]),
    [selectedId, setSelectedId] = useState(''),
    [mode, setMode] = useState('original'),
    [content, setContent] = useState<any>(),
    [outline, setOutline] = useState<any[]>([]),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false),
    [note, setNote] = useState<string | null>(null),
    [noteName, setNoteName] = useState('阅读笔记.md')
  const selected = items.find((a) => a.attachmentRef === selectedId)
  const base = `/documents/${documentId}/attachments`
  async function refresh() {
    setItems(await api(base))
  }
  useEffect(() => {
    let disposed = false
    const update = () =>
      api(base)
        .then((a) => {
          if (!disposed) setItems(a)
        })
        .catch((e) => {
          if (!disposed) setError(e.message)
        })
    void update()
    const timer = setInterval(update, 3000)
    return () => {
      disposed = true
      clearInterval(timer)
    }
  }, [documentId])
  useEffect(() => {
    setContent(undefined)
    setOutline([])
    setError('')
    if (
      !selected ||
      !selected.textReadable ||
      (!selected.mediaType.startsWith('text/') && mode !== 'structured')
    )
      return
    let disposed = false
    void Promise.all([api(`${base}/${selectedId}/text`), api(`${base}/${selectedId}/outline`)])
      .then(([c, o]) => {
        if (!disposed) {
          setContent(c)
          setOutline(o)
        }
      })
      .catch((e) => {
        if (!disposed) setError(e.message)
      })
    return () => {
      disposed = true
    }
  }, [documentId, selectedId, selected?.textReadable, mode])
  async function upload(files: File[]) {
    setBusy(true)
    let count = 0
    const failures: string[] = []
    for (const f of files)
      try {
        const result = await uploadAttachment(documentId, f)
        count++
        setSelectedId(result.attachment.attachmentRef)
      } catch (e) {
        failures.push(f.name + '：' + (e as Error).message)
      }
    try {
      await refresh()
    } catch (e) {
      failures.push((e as Error).message)
    }
    setBusy(false)
    setError(failures.join('\n'))
    notify(`已添加 ${count}/${files.length} 个附件`)
    return count === files.length
  }
  async function loadMore(signal: AbortSignal) {
    const q = content.next
      ? `startOrdinal=${content.next.startOrdinal}&charOffset=${content.next.charOffset}`
      : `offset=${content.nextOffset}`
    const next = await api(`${base}/${selectedId}/text?${q}`, undefined, 'GET', signal)
    if (!signal.aborted)
      setContent({
        ...next,
        ...(next.blocks
          ? { blocks: [...(content.blocks ?? []), ...next.blocks] }
          : { text: (content.text ?? '') + next.text }),
      })
  }
  return (
    <section className="attachments-panel">
      <h3>附件与笔记</h3>
      <p className="muted">
        附件保存在这篇文献下面，并继承它的阅读授权。PDF 串行进入 MinerU；EPUB 本机解析；MD/TXT
        笔记直接读取。图片保留原图预览。
      </p>
      <div className="row">
        <label className="button">
          导入附件（可多选）
          <input
            aria-label="选择附件文件"
            type="file"
            multiple
            accept=".pdf,.epub,.md,.markdown,.txt,.png,.jpg,.jpeg,.webp,.gif"
            disabled={busy}
            onChange={(e) => {
              void upload(Array.from(e.target.files ?? []))
              e.target.value = ''
            }}
          />
        </label>
        <button disabled={busy} onClick={() => setNote('')}>
          新建 Markdown 笔记
        </button>
      </div>
      {busy && <p role="status">正在保存附件…</p>}
      {note !== null && (
        <div className="card">
          <label>
            笔记文件名
            <input value={noteName} onChange={(e) => setNoteName(e.target.value)} />
          </label>
          <label>
            笔记内容
            <textarea
              rows={9}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="支持 Markdown，以及 $行内公式$ 和 $$独立公式$$"
            />
          </label>
          <div className="row">
            <button disabled={busy} onClick={() => setNote(null)}>
              取消
            </button>
            <button
              disabled={busy || !note.trim() || !noteName.trim()}
              onClick={async () => {
                if (
                  await upload([
                    new File([note], /\.md$/i.test(noteName) ? noteName : noteName + '.md', {
                      type: 'text/markdown',
                    }),
                  ])
                )
                  setNote(null)
              }}
            >
              保存为附件
            </button>
          </div>
        </div>
      )}
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      <div className="attachment-list">
        {items.map((a) => (
          <button
            key={a.attachmentRef}
            className={selectedId === a.attachmentRef ? 'active' : ''}
            onClick={() => {
              setSelectedId(a.attachmentRef)
              setMode('original')
            }}
          >
            <strong>{a.name}</strong>
            <small>
              {Math.ceil(a.size / 1024)} KiB · {stateLabels[a.parseState] ?? a.parseState} ·{' '}
              {date(a.createdAt)}
            </small>
          </button>
        ))}
      </div>
      {!items.length && <p className="muted">还没有附件，可以添加补充材料或阅读笔记。</p>}
      {selected && (
        <div className="attachment-preview">
          <div className="row spread">
            <h4>{selected.name}</h4>
            <DeleteAction
              label="移除附件"
              description={
                <p>
                  解除「{selected.name}」与此文献的关联，AI
                  将不能再通过此文献读取它。磁盘文件保留，其他文献的同名或相同附件不受影响。
                </p>
              }
              action={() => api(`${base}/${selectedId}`, undefined, 'DELETE')}
              onDone={() => {
                setSelectedId('')
                void refresh().catch((e) => setError(e.message))
              }}
              onError={notify}
            />
            <a className="button" href={`/api${base}/${selectedId}/file?download=1`}>
              下载附件
            </a>
          </div>
          {!selected.mediaType.startsWith('text/') && !selected.mediaType.startsWith('image/') && (
            <div className="segmented">
              <button className={mode === 'original' ? 'active' : ''} onClick={() => setMode('original')}>
                原文件
              </button>
              <button
                className={mode === 'structured' ? 'active' : ''}
                disabled={!selected.textReadable}
                onClick={() => setMode('structured')}
              >
                解析内容与目录
              </button>
            </div>
          )}
          {!selected.textReadable && !selected.mediaType.startsWith('image/') && (
            <p className="muted">
              {stateLabels[selected.parseState] ?? selected.parseState}
              。可先看原文件；解析完成后可检索和读取正文，失败时在「导入任务」中查看原因。
            </p>
          )}
          {selected.mediaType === 'application/pdf' && mode === 'original' ? (
            <iframe title="PDF 附件预览" src={`/api${base}/${selectedId}/file#view=FitH`} />
          ) : selected.mediaType.startsWith('image/') ? (
            <img alt={selected.name} src={`/api${base}/${selectedId}/file`} />
          ) : selected.mediaType === 'application/epub+zip' && mode === 'original' ? (
            <p>可下载原 EPUB，或切换到「解析内容与目录」阅读。</p>
          ) : (
            content && (
              <>
                {outline.length > 0 && (
                  <details>
                    <summary>附件目录（{outline.length}）</summary>
                    {outline.map((o) => (
                      <button
                        key={o.id}
                        onClick={async () => {
                          try {
                            setContent(await api(`${base}/${selectedId}/text?startOrdinal=${o.startOrdinal}`))
                          } catch (e) {
                            setError((e as Error).message)
                          }
                        }}
                      >
                        {o.title}
                      </button>
                    ))}
                  </details>
                )}
                {content.blocks ? (
                  <div className="structured" onCopy={handleStructuredCopy}>
                    {content.blocks.map((b: any, i: number) => (
                      <section className={'block ' + b.type} key={b.id + ':' + i}>
                        {b.type === 'image' && b.assetPath?.startsWith('sha256/') && (
                          <img
                            alt={b.text || '附件图片'}
                            src={`/api${base}/${selectedId}/assets/${b.assetPath.slice(7)}`}
                          />
                        )}
                        <small>
                          第 {b.page} 页 · 段落 {b.ordinal}
                        </small>
                        <StructuredBlockBody block={b} renderMath={true} />
                      </section>
                    ))}
                  </div>
                ) : selected.mediaType === 'text/markdown' ? (
                  <NoteMarkdown text={content.text} />
                ) : (
                  <pre>{content.text}</pre>
                )}
                {(content.next || (content.nextOffset !== null && content.nextOffset !== undefined)) && (
                  <AutoContinue
                    key={documentId + ':' + selectedId + ':' + mode}
                    cursorKey={JSON.stringify(content.next ?? content.nextOffset)}
                    onLoad={loadMore}
                  />
                )}
              </>
            )
          )}
        </div>
      )}
    </section>
  )
}
