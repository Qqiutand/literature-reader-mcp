import { useEffect, useRef, useState, type ReactNode } from 'react'
import { folderPath } from './api.ts'
export function Modal({
  title,
  children,
  onClose,
  wide = false,
  className = '',
}: {
  title: string
  children: ReactNode
  onClose: () => void
  wide?: boolean
  className?: string
}) {
  const dialogRef = useRef<HTMLElement>(null)
  useEffect(() => {
    const listener = (e: KeyboardEvent) => {
      const dialogs = document.querySelectorAll('[role="dialog"]')
      if (e.key === 'Escape' && dialogs[dialogs.length - 1] === dialogRef.current) onClose()
    }
    window.addEventListener('keydown', listener)
    return () => window.removeEventListener('keydown', listener)
  }, [onClose])
  return (
    <div
      className="modal-shade"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <section
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className={'modal ' + (wide ? 'wide ' : '') + className}
      >
        <header>
          <h2>{title}</h2>
          <button aria-label="关闭对话框" onClick={onClose}>
            ×
          </button>
        </header>
        {children}
      </section>
    </div>
  )
}
export function Copy({ text, label = '复制' }: { text: string; label?: string }) {
  const [done, setDone] = useState(false)
  return (
    <button
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text)
          setDone(true)
          setTimeout(() => setDone(false), 1800)
        } catch {
          setDone(false)
        }
      }}
    >
      {done ? '已复制' : label}
    </button>
  )
}
export function Download({ text, name }: { text: string; name: string }) {
  return (
    <button
      onClick={() => {
        const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' })),
          a = document.createElement('a')
        a.href = url
        a.download = name
        a.click()
        setTimeout(() => URL.revokeObjectURL(url), 1000)
      }}
    >
      下载配置
    </button>
  )
}
export function FolderOptions({ folders }: { folders: any[] }) {
  return (
    <>
      <option value="">未分类</option>
      {folders.map((f) => (
        <option key={f.id} value={f.id}>
          {folderPath(folders, f.id)}
        </option>
      ))}
    </>
  )
}
