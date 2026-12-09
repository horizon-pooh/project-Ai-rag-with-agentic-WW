import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { refreshDispositions, useDispositions } from '../lib/dispositions'

export const MAX_NOTE = 500

interface Props {
  busy: boolean
  /** the server's answer to the last try (e.g. 400 "please type a reason"), shown in the dialog */
  error: string | null
  /** `note` is trimmed, and only set for an option with `needs_note` */
  onConfirm: (disposition: string, note: string | null) => void
  onCancel: () => void
}

export default function CloseDialog({ busy, error: submitError, onConfirm, onCancel }: Props) {
  const { items, error } = useDispositions()
  const [chosen, setChosen] = useState('')
  const [note, setNote] = useState('')
  const noteRef = useRef<HTMLTextAreaElement>(null)
  // Arrow keys move through the radio group: do not pull focus into the text box while doing that.
  const arrowing = useRef(false)
  const [focusNote, setFocusNote] = useState(false)

  // Someone may have changed the options since this page loaded: refetch in the background.
  useEffect(() => refreshDispositions(), [])

  const options = (items ?? []).filter((d) => d.active)
  const option = options.find((d) => d.key === chosen) ?? null
  const needsNote = option?.needs_note ?? false
  const trimmed = note.trim()
  const canConfirm = option !== null && (!needsNote || trimmed.length > 0) && !busy

  // The chosen option was hidden by an admin meanwhile: make them pick again.
  useEffect(() => {
    if (chosen && items && !items.some((d) => d.key === chosen && d.active)) setChosen('')
  }, [chosen, items])

  useEffect(() => {
    if (focusNote && needsNote) noteRef.current?.focus()
    if (focusNote) setFocusNote(false)
  }, [focusNote, needsNote])

  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) onCancel()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [busy, onCancel])

  const pick = (key: string) => {
    setChosen(key)
    if (!arrowing.current) setFocusNote(true)
    arrowing.current = false
  }

  const onChoicesKey = (e: KeyboardEvent<HTMLDivElement>) => {
    arrowing.current = e.key.startsWith('Arrow')
  }

  const confirm = () => {
    if (!option || !canConfirm) return
    onConfirm(option.key, option.needs_note ? trimmed : null)
  }

  return (
    <div className="overlay" role="presentation" onClick={() => !busy && onCancel()}>
      <div
        className="dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="close-title"
        onClick={(e) => e.stopPropagation()}
      >
        <h2 id="close-title">ปิดเคส</h2>
        <p className="muted">เลือกผลของเคส ลูกค้าจะกลับไปคุยกับผู้ช่วย AI</p>

        {error && (
          <div className="alert alert-error" role="alert">
            {error}
          </div>
        )}
        {!error && items === null && <p className="muted">กำลังโหลด…</p>}
        {items !== null && options.length === 0 && (
          <div className="alert alert-error">ยังไม่ได้ตั้งค่าผลของเคสในระบบ จึงปิดเคสไม่ได้ ติดต่อผู้ดูแลระบบ</div>
        )}
        {options.length > 0 && (
          <div
            className="choices"
            role="radiogroup"
            aria-labelledby="close-title"
            onKeyDown={onChoicesKey}
            onPointerDown={() => {
              arrowing.current = false
            }}
          >
            {options.map((d) => (
              <label key={d.key} className={`choice${chosen === d.key ? ' checked' : ''}`}>
                <input
                  type="radio"
                  name="disposition"
                  value={d.key}
                  checked={chosen === d.key}
                  onChange={() => pick(d.key)}
                />
                {d.label}
              </label>
            ))}
          </div>
        )}

        {needsNote && option && (
          <div className="note-field">
            <label htmlFor="close-note">
              ระบุเหตุผล <span className="req">(จำเป็น)</span>
            </label>
            <textarea
              id="close-note"
              ref={noteRef}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              maxLength={MAX_NOTE}
              rows={3}
              required
              aria-required="true"
              aria-describedby="close-note-count"
              placeholder={`เหตุผลที่เลือก "${option.label}"`}
              readOnly={busy}
            />
            <div className="note-meta">
              {!trimmed && <span>พิมพ์เหตุผลก่อนจึงปิดเคสได้</span>}
              <span id="close-note-count" className="note-count">
                {note.length}/{MAX_NOTE} ตัวอักษร
              </span>
            </div>
          </div>
        )}

        {submitError && (
          <div className="alert alert-error" role="alert">
            {submitError}
          </div>
        )}

        <div className="dialog-actions">
          <button type="button" className="btn secondary" onClick={onCancel} disabled={busy}>
            ยกเลิก
          </button>
          <button type="button" className="btn primary" disabled={!canConfirm} onClick={confirm}>
            {busy ? 'กำลังปิด…' : 'ปิดเคส'}
          </button>
        </div>
      </div>
    </div>
  )
}
