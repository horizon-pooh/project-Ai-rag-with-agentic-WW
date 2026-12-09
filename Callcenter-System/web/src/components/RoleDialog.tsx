import { useEffect, useState } from 'react'
import type { Role, StaffRow } from '../api/types'
import { ROLE_HINT, ROLE_LABEL, SOURCE_LABEL, roleLabel } from '../lib/roles'

export type RoleChoice = Role | 'auto'

const CHOICES: RoleChoice[] = ['user', 'dev', 'admin', 'auto']

interface Props {
  row: StaffRow
  busy: boolean
  error: string | null
  onConfirm: (choice: RoleChoice) => void
  onCancel: () => void
}

/** Admin: change one person's role, with what the change means spelled out before confirming. */
export default function RoleDialog({ row, busy, error, onConfirm, onCancel }: Props) {
  const current: RoleChoice | null = row.source === 'manual' && row.role ? row.role : row.source === 'auto' ? 'auto' : null
  const [chosen, setChosen] = useState<RoleChoice | null>(null)

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) onCancel()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [busy, onCancel])

  const effects: string[] = []
  if (chosen === 'admin') effects.push('คนนี้จะเห็นแชทและเบอร์ลูกค้าทุกสาขา และเปลี่ยนสิทธิ์ของคนอื่นได้')
  if (chosen === 'dev') effects.push('คนนี้จะเห็นแค่ Dashboard ระบบ ไม่เห็นแชทหรือข้อมูลลูกค้า')
  if (chosen === 'user' && !row.store_active)
    effects.push('สาขาใน AD ของคนนี้ยังไม่เปิดใช้งานในระบบ จะเข้าสู่ระบบได้แต่เปิดแชทลูกค้าไม่ได้')
  if (chosen === 'auto')
    effects.push(
      'ระบบจะคิดสิทธิ์จากกฎอัตโนมัติทันทีและทุกครั้งที่เข้าสู่ระบบ: แผนกอยู่ในกฎและสาขาเปิดใช้งาน = user ไม่อย่างนั้นจะไม่มีสิทธิ์',
    )
  if (chosen && row.role && chosen !== current) effects.push('คนนี้จะถูกออกจากระบบทันที และต้องเข้าสู่ระบบใหม่')

  const canConfirm = chosen !== null && chosen !== current && !busy

  return (
    <div className="overlay" role="presentation" onClick={() => !busy && onCancel()}>
      <div
        className="dialog role-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="role-title"
        onClick={(e) => e.stopPropagation()}
      >
        <h2 id="role-title">เปลี่ยนสิทธิ์ของ {row.name}</h2>
        <p className="muted">
          ตอนนี้: <strong>{roleLabel(row.role)}</strong>
          {row.source ? ` (${SOURCE_LABEL[row.source]})` : ''} · {row.department ?? 'ไม่ระบุแผนก'} ·{' '}
          {row.store_name ?? row.office ?? 'ไม่พบสาขา'}
        </p>

        <div className="choices" role="radiogroup" aria-labelledby="role-title">
          {CHOICES.map((c) => (
            <label key={c} className={`choice${chosen === c ? ' checked' : ''}${c === current ? ' current' : ''}`}>
              <input
                type="radio"
                name="role"
                value={c}
                checked={chosen === c}
                disabled={c === current || busy}
                onChange={() => setChosen(c)}
              />
              <span>
                <span className="choice-title">
                  {c === 'auto' ? 'คืนให้ระบบคำนวณ (อัตโนมัติ)' : ROLE_LABEL[c]}
                  {c === current && <span className="muted small"> · ตอนนี้</span>}
                </span>
                <span className="choice-hint">
                  {c === 'auto' ? 'ใช้กฎแผนกในแท็บ "กฎอัตโนมัติ" ได้แค่ user' : ROLE_HINT[c]}
                </span>
              </span>
            </label>
          ))}
        </div>

        {effects.length > 0 && (
          <ul className="alert alert-warn effects">
            {effects.map((t) => (
              <li key={t}>{t}</li>
            ))}
          </ul>
        )}
        {error && (
          <div className="alert alert-error" role="alert">
            {error}
          </div>
        )}

        <div className="dialog-actions">
          <button type="button" className="btn ghost" onClick={onCancel} disabled={busy}>
            ยกเลิก
          </button>
          <button
            type="button"
            className="btn primary"
            disabled={!canConfirm}
            onClick={() => chosen && onConfirm(chosen)}
          >
            {busy ? 'กำลังบันทึก…' : 'ยืนยันเปลี่ยนสิทธิ์'}
          </button>
        </div>
      </div>
    </div>
  )
}
