import { createContext, useCallback, useContext, useState, type ReactNode } from 'react'

type ToastKind = 'info' | 'error' | 'alert'
interface Toast {
  id: number
  text: string
  kind: ToastKind
  onClick?: () => void
}

type ShowToast = (text: string, kind?: ToastKind, onClick?: () => void) => void
const ToastContext = createContext<ShowToast | null>(null)

let nextId = 1
const TOAST_MS = 6000

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([])

  const dismiss = useCallback((id: number) => setToasts((ts) => ts.filter((t) => t.id !== id)), [])

  const show = useCallback<ShowToast>(
    (text, kind = 'info', onClick) => {
      const id = nextId++
      setToasts((ts) => [...ts.slice(-4), { id, text, kind, onClick }])
      window.setTimeout(() => dismiss(id), TOAST_MS)
    },
    [dismiss],
  )

  return (
    <ToastContext.Provider value={show}>
      {children}
      <div className="toasts" role="status" aria-live="polite">
        {toasts.map((t) => (
          <button
            key={t.id}
            type="button"
            className={`toast toast-${t.kind}`}
            onClick={() => {
              t.onClick?.()
              dismiss(t.id)
            }}
          >
            {t.text}
          </button>
        ))}
      </div>
    </ToastContext.Provider>
  )
}

export function useToast(): ShowToast {
  const v = useContext(ToastContext)
  if (!v) throw new Error('useToast outside ToastProvider')
  return v
}
