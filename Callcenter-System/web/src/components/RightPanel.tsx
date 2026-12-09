import { useState } from 'react'
import { api } from '../api/endpoints'
import type { Me, TicketDetail } from '../api/types'
import { CLOSE_REASON_LABEL, customerLabel, errorText, eventText, formatDateTime, ticketCode } from '../lib/format'
import { dispositionLabel as labelOf, useDispositions } from '../lib/dispositions'
import { useToast } from '../state/toast'
import { StatusBadge } from './Ui'

interface Props {
  ticket: TicketDetail
  me: Me
  /** refetch the ticket (the reveal writes a timeline event) */
  onChanged: () => void
}

/** Customer info + ticket timeline. Key it by ticket id so a revealed phone does not carry over. */
export default function RightPanel({ ticket: t, me, onChanged }: Props) {
  const toast = useToast()
  // undefined = not revealed yet; null = revealed but no phone was captured
  const [phone, setPhone] = useState<string | null | undefined>(undefined)
  const [revealing, setRevealing] = useState(false)
  const { items: dispositions } = useDispositions()
  const dispositionLabel = t.disposition ? labelOf(t.disposition, dispositions) : null
  const who = customerLabel(t.customer)

  const reveal = async () => {
    setRevealing(true)
    try {
      setPhone((await api.revealMobile(t.id)).mobile)
      onChanged()
    } catch (e) {
      toast(errorText(e), 'error')
    } finally {
      setRevealing(false)
    }
  }

  return (
    <aside className="side">
      <section className="panel-card">
        <h3>ข้อมูลลูกค้า</h3>
        <dl>
          <dt>ชื่อ</dt>
          <dd className={who.known ? 'strong' : 'muted'}>{who.known ? who.name : 'ยังไม่ทราบชื่อ LINE'}</dd>
          <dt>รหัสลูกค้า</dt>
          <dd>{t.customer.id !== null ? `#${t.customer.id}` : '-'}</dd>
          <dt>สาขา</dt>
          <dd>{t.store_name}</dd>
          <dt>เบอร์โทร</dt>
          <dd>
            {phone === undefined ? t.customer.mobile_masked || 'ไม่มีเบอร์' : (phone ?? 'ไม่มีเบอร์')}
            {me.role === 'admin' && phone === undefined && t.customer.mobile_masked && (
              <button type="button" className="btn secondary small" disabled={revealing} onClick={() => void reveal()}>
                แสดงเบอร์
              </button>
            )}
          </dd>
          {phone !== undefined && (
            <dd className="hint">การแสดงเบอร์เต็มถูกบันทึกในไทม์ไลน์ของตั๋ว</dd>
          )}
        </dl>
      </section>

      <section className="panel-card">
        <h3>ตั๋ว {ticketCode(t)}</h3>
        <dl>
          <dt>สถานะ</dt>
          <dd>
            <StatusBadge status={t.status} />
          </dd>
          <dt>เปิดเมื่อ</dt>
          <dd>{formatDateTime(t.opened_at)}</dd>
          <dt>ผู้ดูแล</dt>
          <dd>{t.assignee?.name ?? '-'}</dd>
          {t.assigned_at && (
            <>
              <dt>รับเคสเมื่อ</dt>
              <dd>{formatDateTime(t.assigned_at)}</dd>
            </>
          )}
          {t.closed_at && (
            <>
              <dt>ปิดเมื่อ</dt>
              <dd>{formatDateTime(t.closed_at)}</dd>
            </>
          )}
          {t.close_reason && (
            <>
              <dt>เหตุที่ปิด</dt>
              <dd>{CLOSE_REASON_LABEL[t.close_reason]}</dd>
            </>
          )}
          {dispositionLabel && (
            <>
              <dt>ผลของเคส</dt>
              <dd>{dispositionLabel}</dd>
            </>
          )}
          {t.close_note && (
            <>
              <dt className="dt-top">เหตุผล</dt>
              <dd className="close-note">{t.close_note}</dd>
            </>
          )}
        </dl>
      </section>

      <section className="panel-card">
        <h3>ไทม์ไลน์</h3>
        {t.events.length === 0 ? (
          <p className="muted small">ยังไม่มีเหตุการณ์</p>
        ) : (
          <ol className="timeline">
            {t.events.map((ev, i) => (
              <li key={`${ev.type}-${ev.at}-${i}`} className={`ev ev-${ev.type}`}>
                <span className="ev-time">{formatDateTime(ev.at)}</span>
                <span>{eventText(ev)}</span>
              </li>
            ))}
          </ol>
        )}
      </section>
    </aside>
  )
}
