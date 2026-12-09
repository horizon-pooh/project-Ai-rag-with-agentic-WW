import { ApiError } from '../api/client'
import type { CloseReason, Customer, HandoffReason, SenderType, TicketEvent, TicketStatus } from '../api/types'

export function formatAge(fromIso: string, now: number): string {
  const mins = Math.max(0, Math.floor((now - new Date(fromIso).getTime()) / 60_000))
  if (mins < 1) return 'เพิ่งเข้ามา'
  if (mins < 60) return `${mins} นาที`
  const hours = Math.floor(mins / 60)
  if (hours < 24) return `${hours} ชม. ${mins % 60} นาที`
  return `${Math.floor(hours / 24)} วัน`
}

export function formatTime(iso: string): string {
  const d = new Date(iso)
  const sameDay = d.toDateString() === new Date().toDateString()
  return sameDay ? clock(d) : formatDayTime(iso)
}

const clock = (d: Date) => d.toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' })

/** "5 พ.ย. 11:20" (with the year when it is not this year). */
export function formatDayTime(iso: string): string {
  const d = new Date(iso)
  const opts: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }
  if (d.getFullYear() !== new Date().getFullYear()) opts.year = 'numeric'
  return d.toLocaleString('th-TH', opts)
}

/** "11:16–11:18" today, "4 พ.ย. 11:16–11:18" another day, full dates when the range spans days. */
export function formatTimeRange(fromIso: string, toIso: string | null): string {
  const a = new Date(fromIso)
  const start = a.toDateString() === new Date().toDateString() ? clock(a) : formatDayTime(fromIso)
  if (!toIso) return start
  const b = new Date(toIso)
  return `${start}–${a.toDateString() === b.toDateString() ? clock(b) : formatDayTime(toIso)}`
}

export function formatDateTime(iso: string | null): string {
  if (!iso) return '-'
  return new Date(iso).toLocaleString('th-TH', { dateStyle: 'medium', timeStyle: 'short' })
}

/** What the old backend sent for every customer; treated as "no name". */
const OLD_PLACEHOLDER_NAME = 'ลูกค้า LINE'

export interface CustomerLabel {
  /** LINE display name, or "ลูกค้า #12" / "ลูกค้า LINE" when it is not known */
  name: string
  /** "#12" next to a real name; null when the number is already in `name` or there is none */
  code: string | null
  /** one letter for the avatar ("#" when the name is not known) */
  initial: string
  /** `name` is the customer's real LINE name */
  known: boolean
}

/** How every page names a ticket: "AA00001" (tickets.ticket_no), or "#119" when it has none. */
export function ticketCode(t: { id: number; ticket_no?: string | null }): string {
  return t.ticket_no ? t.ticket_no : `#${t.id}`
}

/** How every page shows a customer. Render as text only (LINE names are user-controlled). */
export function customerLabel(c: Pick<Customer, 'id' | 'name'>): CustomerLabel {
  const name = c.name?.replace(/\s+/g, ' ').trim() ?? ''
  const known = name !== '' && name !== OLD_PLACEHOLDER_NAME
  const code = c.id !== null ? `#${c.id}` : null
  if (!known) return { name: code ? `ลูกค้า ${code}` : OLD_PLACEHOLDER_NAME, code: null, initial: '#', known }
  return { name, code, initial: firstLetter(name), known }
}

/** First user-visible character (keeps a Thai vowel/tone mark or a whole emoji together). */
function firstLetter(s: string): string {
  if (typeof Intl.Segmenter === 'function') {
    for (const { segment } of new Intl.Segmenter('th', { granularity: 'grapheme' }).segment(s)) return segment
  }
  return Array.from(s)[0] ?? '?'
}

export const HANDOFF_LABEL: Record<HandoffReason, string> = {
  menu: 'ลูกค้ากดปุ่มติดต่อพนักงาน',
  keyword: 'ลูกค้าพิมพ์ขอคุยกับพนักงาน',
  ai_failure: 'AI ตอบไม่ได้',
}

export const STATUS_LABEL: Record<TicketStatus, string> = {
  open: 'รอรับ',
  assigned: 'มีคนดูแล',
  closed: 'ปิดแล้ว',
}

export const CLOSE_REASON_LABEL: Record<CloseReason, string> = {
  user_resumed: 'ลูกค้ากลับไปคุยกับ AI',
  staff_closed: 'เจ้าหน้าที่ปิดเคส',
  timeout: 'ไม่มีความเคลื่อนไหวนานเกินกำหนด ระบบปิดเอง',
}

export const SENDER_LABEL: Record<SenderType, string> = {
  customer: 'ลูกค้า',
  bot: 'ผู้ช่วย AI',
  staff: 'เจ้าหน้าที่',
}

const EVENT_LABEL: Record<TicketEvent['type'], string> = {
  opened: 'ลูกค้าขอคุยกับเจ้าหน้าที่',
  claimed: 'รับเคส',
  released: 'ปล่อยเคส',
  closed: 'ปิดเคส',
  unreachable: 'ติดต่อลูกค้าไม่ได้',
  phone_revealed: 'แสดงเบอร์เต็ม',
  send_failed: 'ส่งข้อความไม่สำเร็จ',
}

export function eventText(ev: TicketEvent): string {
  const who =
    ev.actor.name ?? (ev.actor.type === 'customer' ? 'ลูกค้า' : ev.actor.type === 'system' ? 'ระบบ' : 'เจ้าหน้าที่')
  return `${EVENT_LABEL[ev.type]} · ${who}`
}

/** Thai text for an error from any API call except login (the login page has its own). */
export function errorText(e: unknown): string {
  if (!(e instanceof ApiError)) return 'เกิดข้อผิดพลาดที่ไม่คาดคิด'
  switch (e.code) {
    case 'network':
      return 'ติดต่อเซิร์ฟเวอร์ไม่ได้ ตรวจสอบเครือข่ายแล้วลองใหม่'
    case 'unauthenticated':
      return 'หมดเวลาการเข้าสู่ระบบ กรุณาเข้าสู่ระบบใหม่'
    case 'forbidden':
      return 'บัญชีนี้ไม่มีสิทธิ์ทำรายการนี้'
    case 'csrf':
      return 'คำขอถูกปฏิเสธ (CSRF) ลองโหลดหน้าใหม่'
    case 'not_found':
      return 'ไม่พบรายการนี้'
    case 'already_claimed':
      return 'มีคนรับเคสนี้แล้ว'
    case 'conflict':
      return e.serverMessage ?? 'สถานะของเคสเปลี่ยนไปแล้ว ทำรายการนี้ไม่ได้'
    case 'bad_request':
      return e.serverMessage ?? 'ข้อมูลไม่ถูกต้อง'
    case 'not_ready':
      return 'ระบบตั๋วยังไม่พร้อมใช้งาน'
    default:
      return e.serverMessage ?? `เกิดข้อผิดพลาด (${e.status || 'เครือข่าย'})`
  }
}
