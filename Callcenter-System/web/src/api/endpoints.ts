// One function per route in docs/API_CONTRACT.md.
import { del, get, patch, post, put } from './client'
import type {
  AdminDisposition,
  AuthDomain,
  StoreRef,
  ConversationInfo,
  Customer,
  ConversationTicket,
  DashboardPeriod,
  DepartmentRow,
  Disposition,
  DispositionPatch,
  InboxTab,
  Me,
  Message,
  MessagePage,
  Role,
  RoleRule,
  ServiceDashboard,
  StaffPage,
  StaffQuery,
  StaffRow,
  TicketCounts,
  TicketDetail,
  TicketPage,
  TicketSummary,
} from './types'

// A backend from before "Customer history" sends messages without these fields and no `conversations`.
// Fill them so the chat page keeps working until it restarts (non-AI messages = this ticket).
type NewMessageFields = 'conversation_id' | 'ticket_id' | 'message_type' | 'media'
type MessageWire = Omit<Message, NewMessageFields> & Partial<Pick<Message, NewMessageFields>>
type ConversationTicketWire = Omit<ConversationTicket, 'close_note'> & { close_note?: string | null }
type ConversationInfoWire = Omit<ConversationInfo, 'tickets'> & { tickets: ConversationTicketWire[] }
interface MessagePageWire {
  items: MessageWire[]
  has_more: boolean
  conversations?: ConversationInfoWire[]
}

// A backend from before "customer names" sends `customer` without `id` (and name "ลูกค้า LINE").
type CustomerWire = Partial<Customer>
type TicketSummaryWire = Omit<TicketSummary, 'customer'> & { customer: CustomerWire }
interface TicketPageWire {
  items: TicketSummaryWire[]
  next_cursor: string | null
}

// A backend from before "close note" sends tickets without `close_note` and dispositions with only key + label.
type TicketDetailWire = Omit<TicketDetail, 'close_note' | 'customer'> & {
  close_note?: string | null
  customer: CustomerWire
}
type DispositionWire = Pick<Disposition, 'key' | 'label'> & Partial<Omit<Disposition, 'key' | 'label'>>
type AdminDispositionWire = DispositionWire & { used_count?: number }

function toCustomer(c: CustomerWire | null | undefined): Customer {
  return {
    id: typeof c?.id === 'number' ? c.id : null,
    name: typeof c?.name === 'string' ? c.name : null,
    mobile_masked: c?.mobile_masked ?? null,
  }
}

function toTicketSummary(t: TicketSummaryWire): TicketSummary {
  return { ...t, customer: toCustomer(t.customer) }
}

function toTicket(t: TicketDetailWire): TicketDetail {
  return { ...t, customer: toCustomer(t.customer), close_note: t.close_note ?? null }
}

function toConversation(c: ConversationInfoWire): ConversationInfo {
  return { ...c, tickets: c.tickets.map((t) => ({ ...t, close_note: t.close_note ?? null })) }
}

/** `index` = position in the server's list (the old backend sends it in order, without `sort_order`). */
function toDisposition(d: DispositionWire, index: number): Disposition {
  return {
    key: d.key,
    label: d.label,
    needs_note: d.needs_note ?? d.key === 'other',
    active: d.active ?? true,
    sort_order: d.sort_order ?? index,
  }
}

function toAdminDisposition(d: AdminDispositionWire, index: number): AdminDisposition {
  return { ...toDisposition(d, index), used_count: d.used_count ?? 0 }
}

function toMessage(m: MessageWire, ticketId: number): Message {
  return {
    ...m,
    conversation_id: m.conversation_id ?? 0,
    ticket_id: m.ticket_id !== undefined ? m.ticket_id : m.is_ai_history ? null : ticketId,
    message_type: m.message_type ?? 'text',
    media: m.media ?? null,
  }
}

export const api = {
  // auth and session
  domains: () => get<{ domains: AuthDomain[] }>('/api/auth/domains').then((r) => r.domains),
  login: (domain: string, username: string, password: string) =>
    post<Me>('/api/auth/login', { domain, username, password }),
  logout: () => post<void>('/api/auth/logout'),
  me: () => get<Me>('/api/me'),
  heartbeat: (visible: boolean) => post<void>('/api/me/heartbeat', { visible }),

  // tickets
  tickets: (tab: InboxTab, q: string, cursor: string | null = null) =>
    get<TicketPageWire>('/api/tickets', { tab, q, cursor }).then(
      (p): TicketPage => ({ items: p.items.map(toTicketSummary), next_cursor: p.next_cursor }),
    ),
  counts: () => get<TicketCounts>('/api/tickets/counts'),
  ticket: (id: number) => get<TicketDetailWire>(`/api/tickets/${id}`).then(toTicket),
  messages: (id: number, before: number | null = null, limit = 50): Promise<MessagePage> =>
    get<MessagePageWire>(`/api/tickets/${id}/messages`, { before, limit }).then((p) => ({
      items: p.items.map((m) => toMessage(m, id)),
      has_more: p.has_more,
      conversations: (p.conversations ?? []).map(toConversation),
    })),
  claim: (id: number) => post<TicketDetailWire>(`/api/tickets/${id}/claim`).then(toTicket),
  release: (id: number) => post<TicketDetailWire>(`/api/tickets/${id}/release`).then(toTicket),
  /** `note` only for an option with `needs_note` (trimmed, 1–500 chars), otherwise null */
  close: (id: number, disposition: string, note: string | null) =>
    post<TicketDetailWire>(`/api/tickets/${id}/close`, { disposition, note }).then(toTicket),
  send: (id: number, text: string) =>
    post<MessageWire>(`/api/tickets/${id}/messages`, { text }).then((m) => toMessage(m, id)),
  /** a failed staff reply, same row and the same LINE retry key */
  retry: (id: number, messageId: number) =>
    post<MessageWire>(`/api/tickets/${id}/messages/${messageId}/retry`).then((m) => toMessage(m, id)),
  revealMobile: (id: number) => post<{ mobile: string | null }>(`/api/tickets/${id}/reveal-mobile`),
  /** every option incl. inactive, in `sort_order` */
  dispositions: () =>
    get<{ items: DispositionWire[] }>('/api/dispositions').then((r) =>
      r.items.map(toDisposition).sort((a, b) => a.sort_order - b.sort_order),
    ),

  // admin: staff and roles (migration 0011)
  staff: (query: StaffQuery, cursor: string | null = null) =>
    get<StaffPage>('/api/admin/staff', {
      q: query.q?.trim(),
      store_id: query.store_id,
      role: query.role,
      source: query.source,
      active: query.active === null || query.active === undefined ? null : String(query.active),
      cursor,
    }),
  block: (id: number) => post<StaffRow>(`/api/admin/staff/${id}/block`),
  unblock: (id: number) => post<StaffRow>(`/api/admin/staff/${id}/unblock`),
  setRole: (id: number, role: Role) => put<StaffRow>(`/api/admin/staff/${id}/role`, { role }),
  /** back to auto: the server recomputes it from the rules right away */
  resetRole: (id: number) => del<StaffRow>(`/api/admin/staff/${id}/role`),
  roleRules: () => get<{ items: RoleRule[] }>('/api/admin/role-rules').then((r) => r.items),
  createRoleRule: (department: string) => post<RoleRule>('/api/admin/role-rules', { department }),
  setRoleRuleActive: (id: number, active: boolean) => patch<RoleRule>(`/api/admin/role-rules/${id}`, { active }),
  deleteRoleRule: (id: number) => del<void>(`/api/admin/role-rules/${id}`),
  departments: (q: string) => get<{ items: DepartmentRow[] }>('/api/admin/departments', { q }).then((r) => r.items),
  stores: () => get<{ items: StoreRef[] }>('/api/admin/stores').then((r) => r.items),

  // admin: service dashboard
  serviceDashboard: (period: DashboardPeriod, storeId: string | null) =>
    get<ServiceDashboard>('/api/admin/dashboard/service', { period, store_id: storeId }),

  // admin: close-case options
  adminDispositions: () =>
    get<{ items: AdminDispositionWire[] }>('/api/admin/dispositions').then((r) =>
      r.items.map(toAdminDisposition).sort((a, b) => a.sort_order - b.sort_order),
    ),
  createDisposition: (label: string, needsNote: boolean) =>
    post<DispositionWire>('/api/admin/dispositions', { label, needs_note: needsNote }).then((d) =>
      toDisposition(d, Number.MAX_SAFE_INTEGER),
    ),
  updateDisposition: (key: string, changes: DispositionPatch) =>
    patch<DispositionWire>(`/api/admin/dispositions/${encodeURIComponent(key)}`, changes).then((d) =>
      toDisposition(d, 0),
    ),
  orderDispositions: (keys: string[]) =>
    post<{ items: AdminDispositionWire[] }>('/api/admin/dispositions/order', { keys }).then((r) =>
      r.items.map(toAdminDisposition).sort((a, b) => a.sort_order - b.sort_order),
    ),
  deleteDisposition: (key: string) => del<void>(`/api/admin/dispositions/${encodeURIComponent(key)}`),
}
