// Web-only notifications (STRUCTURE_UX §4, §6.1 #3 #4):
// - new ticket → toast for everyone; sound + browser Notification (tab hidden) when on duty
// - waiting count in the tab title
// - unclaimed overdue tickets → repeating alarm until claimed (on-duty staff and all admins)
// The waiting list is refetched on every ticket event, after a reconnect, and every minute.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useNavigate } from 'react-router-dom'
import { isApiError } from '../api/client'
import { api } from '../api/endpoints'
import type { TicketCounts, TicketPage, TicketSummary } from '../api/types'
import { notifyBrowser } from '../lib/notify'
import { playAlarm, playChime } from '../lib/sound'
import { isLeaderTab } from '../lib/tabs'
import { useMe } from './auth'
import { useLiveEvent } from './live'
import { useToast } from './toast'

const APP_TITLE = 'แชทลูกค้า'
const REFRESH_MS = 60_000
const ALARM_REPEAT_MS = 60_000

interface AlertsValue {
  /** exact numbers from /api/tickets/counts (null until the first answer, or from an older backend) */
  counts: TicketCounts | null
  waitingCount: number
  /** the waiting list has more pages than we fetched */
  waitingMore: boolean
  overdue: TicketSummary[]
  /** API answered 503 not_ready: ticket tables are not built yet */
  notReady: boolean
}

const AlertsContext = createContext<AlertsValue | null>(null)

export function AlertsProvider({ children }: { children: ReactNode }) {
  const me = useMe()
  const navigate = useNavigate()
  const toast = useToast()
  const [page, setPage] = useState<TicketPage | null>(null)
  const [notReady, setNotReady] = useState(false)
  const [counts, setCounts] = useState<TicketCounts | null>(null)
  const timer = useRef<number | undefined>(undefined)

  const load = useCallback(() => {
    // debounce bursts of events into one request
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => {
      api
        .tickets('waiting', '')
        .then((p) => {
          setPage(p)
          setNotReady(false)
        })
        .catch((e: unknown) => {
          if (isApiError(e, 'not_ready')) setNotReady(true)
        })
      api
        .counts()
        .then(setCounts)
        .catch(() => {
          // keep the last numbers; the waiting list above still drives the alarms
        })
    }, 300)
  }, [])

  useEffect(() => {
    load()
    const t = window.setInterval(load, REFRESH_MS)
    return () => {
      window.clearInterval(t)
      window.clearTimeout(timer.current)
    }
  }, [load])

  useLiveEvent((ev) => {
    // a message or a fetched LINE name does not change the waiting list: no refetch, no sound, no toast
    if (ev.type === 'ticket_message' || ev.type === 'customer_updated') return
    // with several tabs open, one tab rings and notifies (W3); every tab still shows the toast
    const lead = isLeaderTab()
    load()
    if (ev.type === 'ticket_new') {
      const open = () => navigate(`/tickets/${ev.ticket_id}`)
      toast('มีลูกค้าใหม่รอรับ', 'alert', open)
      // No shift switch (owner's decision 2026-11-05): everyone logged in gets the sound.
      if (lead) playChime()
      if (lead && document.hidden) notifyBrowser('มีลูกค้าใหม่รอรับ', 'กดเพื่อเปิดหน้าแชท', `new-${ev.ticket_id}`, open)
    } else if (ev.type === 'ticket_overdue' && me.role === 'admin') {
      toast('มีลูกค้ารอเกินเวลาและยังไม่มีคนรับ', 'alert', () => navigate(`/tickets/${ev.ticket_id}`))
    }
  })

  const overdue = useMemo(() => (page?.items ?? []).filter((t) => t.status === 'open' && t.overdue), [page])
  const overdueCount = overdue.length
  const overdueRef = useRef(overdueCount)
  overdueRef.current = overdueCount
  const hasOverdue = overdueCount > 0

  // Repeating alarm while any waiting ticket is overdue (restarts only when that starts/stops).
  useEffect(() => {
    if (!hasOverdue) return
    const ring = () => {
      if (!isLeaderTab()) return
      playAlarm()
      if (document.hidden) {
        notifyBrowser('ลูกค้ารอเกินเวลา', `ยังไม่มีคนรับ ${overdueRef.current} ราย`, 'overdue', () => navigate('/?tab=waiting'))
      }
    }
    ring()
    const t = window.setInterval(ring, ALARM_REPEAT_MS)
    return () => window.clearInterval(t)
  }, [hasOverdue, navigate])

  const waitingCount = counts?.waiting ?? page?.items.length ?? 0
  const waitingMore = counts === null && page?.next_cursor != null

  useEffect(() => {
    document.title = waitingCount > 0 ? `(${waitingCount}${waitingMore ? '+' : ''}) ${APP_TITLE}` : APP_TITLE
    return () => {
      document.title = APP_TITLE
    }
  }, [waitingCount, waitingMore])

  const value = useMemo(
    () => ({ counts, waitingCount, waitingMore, overdue, notReady }),
    [counts, waitingCount, waitingMore, overdue, notReady],
  )
  return <AlertsContext.Provider value={value}>{children}</AlertsContext.Provider>
}

export function useAlerts(): AlertsValue {
  const v = useContext(AlertsContext)
  if (!v) throw new Error('useAlerts outside AlertsProvider')
  return v
}
