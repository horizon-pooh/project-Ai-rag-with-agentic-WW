import { useEffect, useRef, type KeyboardEvent } from 'react'
import { createPortal } from 'react-dom'

interface Props {
  url: string
  onClose: () => void
}

/** Full-size view of a customer image. Esc, the close button or a click outside closes it; focus returns to the opener. */
export default function ImageViewer({ url, onClose }: Props) {
  const closeBtn = useRef<HTMLButtonElement>(null)
  const box = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null
    closeBtn.current?.focus()
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
      if (opener?.isConnected) opener.focus()
    }
  }, [onClose])

  // Keep Tab inside the viewer (the link and the close button).
  const trapTab = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'Tab' || !box.current) return
    const items = box.current.querySelectorAll<HTMLElement>('a[href], button')
    if (items.length === 0) return
    const first = items[0]
    const last = items[items.length - 1]
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault()
      last.focus()
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault()
      first.focus()
    }
  }

  return createPortal(
    <div className="overlay viewer" role="presentation" onClick={onClose}>
      <div
        ref={box}
        className="viewer-box"
        role="dialog"
        aria-modal="true"
        aria-label="รูปจากลูกค้า"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={trapTab}
      >
        <div className="viewer-bar">
          <a className="btn secondary small" href={url} target="_blank" rel="noopener noreferrer">
            เปิดในแท็บใหม่
          </a>
          <button ref={closeBtn} type="button" className="btn secondary small" onClick={onClose}>
            ปิด
          </button>
        </div>
        <img className="viewer-img" src={url} alt="รูปจากลูกค้า" />
      </div>
    </div>,
    document.body,
  )
}
