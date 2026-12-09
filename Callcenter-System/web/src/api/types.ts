// Types for docs/API_CONTRACT.md. Change the contract first, then this file.

/** `user` (called `staff` before migration 0014) answers its own store's chats; `dev` sees system
 * dashboards only (migration 0011). */
export type Role = 'admin' | 'user' | 'dev'
export type RoleSource = 'auto' | 'manual'

export interface Me {
  id: number
  name: string
  role: Role
  department: string
  office: string
  session_expires_at: string
  /** ops_flags.kill_switch is on: nothing reaches LINE, staff replies included (older backend: absent) */
  sending_paused?: boolean
}

/** GET /api/tickets/counts: the "รอรับ" and "ของฉัน" numbers in the caller's scope */
export interface TicketCounts {
  waiting: number
  mine: number
}

export interface AuthDomain {
  key: string
  label: string
}

export type TicketStatus = 'open' | 'assigned' | 'closed'
export type InboxTab = 'waiting' | 'mine' | 'closed'
export type SenderType = 'customer' | 'bot' | 'staff'

export interface StaffRef {
  id: number
  name: string
}

/** `id` = short customer number (`#12`); `name` = LINE display name, null until fetched. */
export interface Customer {
  id: number | null
  name: string | null
  mobile_masked: string | null
}

export interface TicketSummary {
  id: number
  /** readable ticket number "AA00001" (`tickets.ticket_no`, 0018); null past ZZ99999 or from an older backend */
  ticket_no?: string | null
  status: TicketStatus
  /** the store OA the customer wrote to: `tickets.store_id` (e.g. "S017") and `store.store_name` */
  store_id: string
  store_name: string
  customer: Customer
  last_message: { text: string; at: string; sender_type: SenderType } | null
  opened_at: string
  assignee: StaffRef | null
  unreachable: boolean
  unread_count: number
  overdue: boolean
}

export type CloseReason = 'user_resumed' | 'staff_closed' | 'timeout'

export type TicketEventType =
  | 'opened'
  | 'claimed'
  | 'released'
  | 'closed'
  | 'unreachable'
  | 'phone_revealed'
  | 'send_failed'

export interface TicketEvent {
  type: TicketEventType
  at: string
  actor: { type: 'customer' | 'staff' | 'system'; name: string | null }
}

export interface TicketDetail extends TicketSummary {
  /** absent from an older backend */
  handoff_reason?: HandoffReason | null
  assigned_at: string | null
  closed_at: string | null
  close_reason: CloseReason | null
  disposition: string | null
  /** what staff typed when closing (required for options with `needs_note`) */
  close_note: string | null
  events: TicketEvent[]
}

export type MediaKind = 'image' | 'video' | 'audio' | 'file' | 'sticker' | 'location'

/**
 * A customer's media, kept as a link only: nothing is stored on our side. `content_url` streams it
 * from LINE when opened (410 = LINE deleted it, 409 = LINE is still preparing it). null = sent from
 * outside LINE (never opened) or no link: show "(ไฟล์จากแอปอื่น เปิดไม่ได้)".
 */
export interface Media {
  kind: MediaKind
  content_url: string | null
  /** small picture of an image or video */
  preview_url: string | null
  /** video and audio only */
  duration_ms: number | null
  /** file messages only */
  file_name: string | null
  file_size: number | null
  sticker: { package_id: string | null; sticker_id: string | null; image_url: string | null } | null
  /** location messages only: personal data (PDPA), shown here and nowhere else */
  location: { title: string | null; address: string | null; latitude: number | null; longitude: number | null } | null
}

export interface Message {
  id: number
  conversation_id: number
  /** the ticket open in that conversation when the message was stored; null = AI-only stretch */
  ticket_id: number | null
  sender_type: SenderType
  sender_name: string | null
  /** LINE type: text, image, sticker… (non-text customer messages carry a short label in `text`) */
  message_type: string
  text: string
  at: string
  send_status: 'sent' | 'failed' | null
  is_ai_history: boolean
  media: Media | null
}

export interface TicketPage {
  items: TicketSummary[]
  next_cursor: string | null
}

export interface ConversationTicket {
  id: number
  /** see TicketSummary.ticket_no */
  ticket_no?: string | null
  status: TicketStatus
  opened_at: string
  closed_at: string | null
  close_reason: CloseReason | null
  disposition: string | null
  close_note: string | null
  assignee: StaffRef | null
}

export interface ConversationInfo {
  id: number
  opened_at: string
  closed_at: string | null
  close_reason: 'session_expired' | 'ticket_closed' | null
  tickets: ConversationTicket[]
}

/** The whole history of the ticket's customer, across every conversation. */
export interface MessagePage {
  items: Message[]
  has_more: boolean
  conversations: ConversationInfo[]
}

/** A close-case option. `key` never changes; inactive ones stay in the list so old tickets keep their label. */
export interface Disposition {
  key: string
  label: string
  /** the close dialog shows a text box and the note is required */
  needs_note: boolean
  active: boolean
  sort_order: number
}

/** Admin view: plus how many tickets were closed with it (delete only when 0). */
export interface AdminDisposition extends Disposition {
  used_count: number
}

export interface DispositionPatch {
  label?: string
  needs_note?: boolean
  active?: boolean
}

/** A store (table `store`); `id` = store code, e.g. "S017". */
/** one row of the `store` table (GET /api/admin/stores) */
export interface StoreRef {
  store: string
  store_name: string
  active: boolean
}

/** API_CONTRACT "Roles". `role` null = logged in but no access yet ("pending"). */
export interface StaffRow {
  id: number
  ad_domain: string
  ad_username: string
  employee_id: string | null
  name: string
  department: string | null
  title: string | null
  office: string | null
  org_code: string | null
  /** `staff_users.store_id` matched at login, with that store's `store_name` / `active`; all null = no match */
  store_id: string | null
  store_name: string | null
  store_active: boolean | null
  role: Role | null
  source: RoleSource | null
  active: boolean
  last_login_at: string | null
}

export interface StaffPage {
  items: StaffRow[]
  next_cursor: string | null
}

/** `special` = admin + dev; `none` = no role yet */
export type RoleFilter = Role | 'none' | 'special'

export interface StaffQuery {
  q?: string
  store_id?: string | null
  role?: RoleFilter | null
  source?: RoleSource | null
  active?: boolean | null
}

export interface RoleRule {
  id: number
  department: string
  role: 'user'
  active: boolean
  created_by: StaffRef | null
  created_at: string
  updated_at: string
}

export interface DepartmentRow {
  department: string
  people: number
  with_role: number
  has_rule: boolean
  rule_active: boolean | null
}

// Admin service dashboard (DESIGN §8 "สูตร Dashboard งานบริการ", API_CONTRACT "Dashboard")
export type DashboardPeriod = 'today' | '7d' | '30d'
export type HandoffReason = 'menu' | 'keyword' | 'ai_failure'

/** Seconds; null when no ticket qualified (n = 0). */
export interface DurationStat {
  p50_s: number | null
  p90_s: number | null
  n: number
}

export interface ServiceDashboard {
  period: DashboardPeriod
  store_id: string | null
  since: string
  until: string
  live: { waiting: number; oldest_wait_s: number | null; overdue: number; assigned: number }
  tickets: {
    total: number
    by_reason: Record<HandoffReason, number>
    out_of_hours: number
    unreachable: number
  }
  wait: DurationStat
  first_reply: DurationStat
  handle: DurationStat
  closed: {
    total: number
    by_reason: Record<CloseReason, number>
    unclaimed: { total: number; user_resumed: number; timeout: number }
    dispositions: { key: string; label: string; count: number }[]
  }
  /** [Monday … Sunday][hour 0 … 23], Thai time */
  by_hour: number[][]
}

export type ErrorCode =
  | 'bad_request'
  | 'unauthenticated'
  | 'invalid_credentials'
  | 'not_allowed'
  | 'forbidden'
  | 'csrf'
  | 'not_found'
  | 'already_claimed'
  | 'conflict'
  | 'throttled'
  | 'ad_unavailable'
  | 'not_ready'
  // client-side codes (not in the contract)
  | 'network'
  | 'unknown'

// SSE events (ids only; the page refetches what it needs).
export type LiveEvent =
  | { type: 'ticket_new'; ticket_id: number }
  | { type: 'ticket_message'; ticket_id: number; message_id: number }
  | { type: 'ticket_claimed' | 'ticket_released'; ticket_id: number; user_id: number }
  | { type: 'ticket_closed' | 'ticket_closed_by_customer' | 'ticket_timeout'; ticket_id: number }
  | { type: 'customer_unreachable'; ticket_id: number }
  | { type: 'ticket_overdue'; ticket_id: number }
  /** the customer's LINE name was fetched or changed; `ticket_id` = that customer's newest ticket */
  | { type: 'customer_updated'; ticket_id: number }

export const LIVE_EVENT_TYPES: readonly LiveEvent['type'][] = [
  'ticket_new',
  'ticket_message',
  'ticket_claimed',
  'ticket_released',
  'ticket_closed',
  'ticket_closed_by_customer',
  'ticket_timeout',
  'customer_unreachable',
  'ticket_overdue',
  'customer_updated',
]
