import { useState, type ReactNode } from 'react'
import { Modal } from './components.tsx'
export default function DeleteAction({
  label,
  description,
  action,
  onDone,
  onError,
}: {
  label: string
  description: ReactNode
  action: () => Promise<unknown>
  onDone: () => void
  onError: (message: string) => void
}) {
  const [open, setOpen] = useState(false),
    [busy, setBusy] = useState(false)
  return (
    <>
      <button type="button" className="danger" onClick={() => setOpen(true)}>
        {label}
      </button>
      {open && (
        <Modal
          title={label}
          onClose={() => {
            if (!busy) setOpen(false)
          }}
        >
          <div className="modal-body">{description}</div>
          <footer>
            <button disabled={busy} onClick={() => setOpen(false)}>
              取消
            </button>
            <button
              className="danger"
              disabled={busy}
              onClick={async () => {
                setBusy(true)
                try {
                  await action()
                  setOpen(false)
                  onDone()
                } catch (e) {
                  onError((e as Error).message)
                } finally {
                  setBusy(false)
                }
              }}
            >
              确认{label}
            </button>
          </footer>
        </Modal>
      )}
    </>
  )
}
