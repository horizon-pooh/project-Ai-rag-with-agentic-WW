import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, Outlet, useMatch, useNavigate, useSearchParams } from 'react-router-dom'
import { isApiError } from '../api/client'
import { api } from '../api/endpoints'
import type { InboxTab, TicketSummary } from '../api/types'
import { SearchIcon } from '../components/Icons'
import NotReady from '../components/NotReady'
import { EmptyState, StatusBadge } from '../components/Ui'
import { SENDER_LABEL, customerLabel, errorText, formatAge, formatTime, ticketCode } from '../lib/format'
import { useDebounced, useNow } from '../lib/hooks'
import { useAlerts } from '../state/alerts'
import { useLiveEvent } from '../state/live'

const TABS: { key: InboxTab; label: string; empty: string; hint: string }[] = [
  {
    key: 'waiting',
    label: 'รอรับ',
    empty: 'ไม่มีลูกค้ารอรับ',
    hint: 'ลูกค้าที่ขอคุยกับเจ้าหน้าที่จะขึ้นที่นี่ พร้อมเสียงเตือน',
  },
  {
    key: 'mine',
    label: 'ของฉัน',
    empty: 'ยังไม่มีเคสที่คุณดูแลอยู่',
    hint: 'เปิดเคสในแท็บ "รอรับ" แล้วกด "รับเคส" เพื่อเริ่มตอบลูกค้า',
  },
  {
    key: 'closed',
    label: 'ปิดแล้ว',
    empty: 'ยังไม่มีเคสที่ปิดแล้ว',
    hint: 'เคสที่ปิดแล้วจะอยู่ที่นี่ เปิดอ่านย้อนหลังได้',
  },
]

function parseTab(v: string | null): InboxTab {
  return v === 'mine' || v === 'closed' ? v : 'waiting'
}

type LoadState = 'loading' | 'ok' | 'error' | 'not_ready'

export default function InboxPage() {
  const [params, setParams] = useSearchParams()
  const tab = parseTab(params.get('tab'))
  const [query, setQuery] = useState('')
  const q = useDebounced(query.trim(), 300)
  const match = useMatch('/tickets/:id')
  const selectedId = match?.params.id ? Number(match.params.id) : null
  const now = useNow()
  const { counts, waitingCount, waitingMore, notReady } = useAlerts()
  const navigate = useNavigate()
  const searchRef = useRef<HTMLInputElement>(null)

  const [items, setItems] = useState<TicketSummary[]>([])
  const [cursor, setCursor] = useState<string | null>(null)
  const [state, setState] = useState<LoadState>('loading')
  const [error, setError] = useState('')
  const [loadingMore, setLoadingMore] = useState(false)
  const requestNo = useRef(0)
  const refreshTimer = useRef<number | undefined>(undefined)

  const load = useCallback(async () => {
    const no = ++requestNo.current
    try {
      const page = await api.tickets(tab, q)
      if (no !== requestNo.current) return
      setItems(page.items)
      setCursor(page.next_cursor)
      setState('ok')
    } catch (e) {
      if (no !== requestNo.current) return
      if (isApiError(e, 'not_ready')) setState('not_ready')
      else {
        // staff whose AD office matches no active branch get 403 forbidden (contract: branch scope)
        setError(isApiError(e, 'forbidden') ? 'สาขาของคุณยังไม่ได้เปิดใช้ระบบนี้ จึงยังดูตั๋วไม่ได้' : errorText(e))
        setState('error')
      }
    }
  }, [tab, q])

  useEffect(() => {
    setState('loading')
    setItems([])
    void load()
  }, [load])

  useEffect(() => () => window.clearTimeout(refreshTimer.current), [])

  // Every live event can change the list (new ticket, claim, new message → unread count…).
  useLiveEvent(() => {
    window.clearTimeout(refreshTimer.current)
    refreshTimer.current = window.setTimeout(() => void load(), 400)
  })

  const loadMore = async () => {
    if (!cursor) return
    setLoadingMore(true)
    try {
      const page = await api.tickets(tab, q, cursor)
      setItems((prev) => [...prev, ...page.items.filter((t) => !prev.some((p) => p.id === t.id))])
      setCursor(page.next_cursor)
    } catch (e) {
      setError(errorText(e))
    } finally {
      setLoadingMore(false)
    }
  }

  // "ติดต่อลูกค้าไม่ได้" first (sort is stable, the server order stays otherwise)
  const sorted = useMemo(() => [...items].sort((a, b) => Number(b.unreachable) - Number(a.unreachable)), [items])
  const tabInfo = TABS.find((t) => t.key === tab) ?? TABS[0]

  // Tab counts: "รอรับ" from the shared waiting list; "ของฉัน" from this list while it is open.
  const countFor = (key: InboxTab): string | null => {
    if (key === 'waiting') return notReady ? null : `${waitingCount}${waitingMore ? '+' : ''}`
    if (key === 'mine' && counts) return String(counts.mine)
    if (key === 'mine' && tab === 'mine' && state === 'ok') return `${items.length}${cursor ? '+' : ''}`
    return null
  }

  // Keyboard shortcuts while not typing (W8): J / K = next / previous customer in the list, / = search.
  const nav = useRef({ sorted, selectedId, tab })
  nav.current = { sorted, selectedId, tab }
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.altKey || e.metaKey) return
      const el = e.target as HTMLElement | null
      if (el && (el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName))) return
      if (document.querySelector('[role="dialog"]')) return
      const k = e.key.toLowerCase()
      if (k === '/') {
        e.preventDefault()
        searchRef.current?.focus()
        return
      }
      if (k !== 'j' && k !== 'k') return
      const { sorted: list, selectedId: current, tab: t } = nav.current
      if (list.length === 0) return
      const at = list.findIndex((x) => x.id === current)
      const next = at < 0 ? 0 : Math.min(list.length - 1, Math.max(0, at + (k === 'j' ? 1 : -1)))
      e.preventDefault()
      navigate(`/tickets/${list[next].id}${t === 'waiting' ? '' : `?tab=${t}`}`)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [navigate])

  return (
    <div className={`inbox${selectedId ? ' has-ticket' : ''}`}>
      <aside className="inbox-list" aria-label="รายการลูกค้า">
        <div className="inbox-tools">
          <div className="tabs" role="tablist" aria-label="กลุ่มเคส">
            {TABS.map((t) => {
              const count = countFor(t.key)
              return (
                <button
                  key={t.key}
                  type="button"
                  role="tab"
                  aria-selected={t.key === tab}
                  className={t.key === tab ? 'tab active' : 'tab'}
                  onClick={() => setParams(t.key === 'waiting' ? {} : { tab: t.key })}
                >
                  {t.label}
                  {count !== null && (
                    <span className={`tab-count${t.key === 'waiting' && count !== '0' ? ' hot' : ''}`}>{count}</span>
                  )}
                </button>
              )
            })}
          </div>
          <div className="search-box">
            <SearchIcon size={18} />
            <input
              ref={searchRef}
              className="search"
              type="search"
              aria-label="ค้นหาลูกค้า"
              placeholder="เลขตั๋ว (AA00001) หรือเบอร์โทรเต็ม"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
        </div>

        <div className="inbox-scroll">
          {state === 'not_ready' && <NotReady />}
          {state === 'error' && (
            <div className="alert alert-error" role="alert">
              {error}{' '}
              <button type="button" className="linklike" onClick={() => void load()}>
                ลองใหม่
              </button>
            </div>
          )}
          {state === 'loading' && <p className="loading">กำลังโหลด…</p>}
          {state === 'ok' && sorted.length === 0 && (
            <EmptyState
              title={q ? 'ไม่พบรายการที่ค้นหา' : tabInfo.empty}
              hint={q ? 'ลองค้นด้วยชื่อลูกค้า หรือเบอร์โทรแบบเต็ม' : tabInfo.hint}
              icon={q ? <SearchIcon size={28} /> : undefined}
            />
          )}

          <ul className="rows">
            {sorted.map((t) => (
              <li key={t.id}>
                <TicketRow ticket={t} tab={tab} now={now} selected={t.id === selectedId} />
              </li>
            ))}
          </ul>
          {cursor && state === 'ok' && (
            <button type="button" className="btn secondary block" disabled={loadingMore} onClick={() => void loadMore()}>
              {loadingMore ? 'กำลังโหลด…' : 'โหลดเพิ่ม'}
            </button>
          )}
        </div>
      </aside>
      <section className="inbox-pane">
        <Outlet />
      </section>
    </div>
  )
}

function TicketRow({ ticket: t, tab, now, selected }: { ticket: TicketSummary; tab: InboxTab; now: number; selected: boolean }) {
  const last = t.last_message
  const overdue = t.overdue && t.status === 'open'
  const classes = ['row']
  if (selected) classes.push('selected')
  if (t.unreachable) classes.push('unreachable')
  if (overdue) classes.push('overdue')
  const search = tab === 'waiting' ? '' : `?tab=${tab}`
  const who = customerLabel(t.customer)

  return (
    <Link className={classes.join(' ')} to={`/tickets/${t.id}${search}`} aria-current={selected ? 'page' : undefined}>
      <span className={`avatar${who.known ? '' : ' avatar-unknown'}`} aria-hidden="true">
        {who.initial}
      </span>
      <span className="row-body">
        <span className="row-top">
          <span className="row-name">
            <span className="name" title={who.name}>
              {who.name}
            </span>
            {who.code && (
              <span className="cust-code" title={`รหัสลูกค้า ${who.code}`}>
                {who.code}
              </span>
            )}
          </span>
          {t.status === 'closed' ? (
            <span className="age">{formatTime(last?.at ?? t.opened_at)}</span>
          ) : (
            <span className={`age${t.overdue ? ' late' : ''}`} title="อายุของตั๋ว">
              {formatAge(t.opened_at, now)}
            </span>
          )}
        </span>
        <span className="tags">
          <StatusBadge status={t.status} />
          <span className="row-ticket" title="เลขตั๋ว">{ticketCode(t)}</span>
          {overdue && <span className="badge badge-overdue">รอเกินเวลา</span>}
          {t.unreachable && <span className="badge badge-danger">ติดต่อลูกค้าไม่ได้</span>}
        </span>
        <span className="row-mid">
          <span className="last">
            {last ? `${last.sender_type === 'customer' ? '' : `${SENDER_LABEL[last.sender_type]}: `}${last.text}` : '-'}
          </span>
          {t.unread_count > 0 && (
            <span className="count" aria-label={`ยังไม่อ่าน ${t.unread_count} ข้อความ`}>
              {t.unread_count}
            </span>
          )}
        </span>
        <span className="row-bot">
          <span className="row-branch" title="สาขาที่ลูกค้าทักมา">
            {t.store_name}
          </span>
          {' · '}
          {t.customer.mobile_masked || 'ไม่มีเบอร์'}
          {t.assignee && t.status !== 'closed' && ` · ดูแลโดย ${t.assignee.name}`}
        </span>
      </span>
    </Link>
  )
}
