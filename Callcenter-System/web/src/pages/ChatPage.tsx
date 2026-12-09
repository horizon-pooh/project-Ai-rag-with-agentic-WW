import { useCallback, useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react'
import { Link, useLocation, useParams } from 'react-router-dom'
import { isApiError } from '../api/client'
import { api } from '../api/endpoints'
import type { ConversationInfo, Message, MessagePage, TicketDetail } from '../api/types'
import CloseDialog from '../components/CloseDialog'
import MessageList from '../components/MessageList'
import { BackIcon, LockIcon, SendIcon } from '../components/Icons'
import NotReady from '../components/NotReady'
import RightPanel from '../components/RightPanel'
import { EmptyState, StatusBadge } from '../components/Ui'
import { refreshDispositions } from '../lib/dispositions'
import { getDraft, setDraft } from '../lib/drafts'
import { HANDOFF_LABEL, customerLabel, errorText, formatDayTime, ticketCode } from '../lib/format'
import { useOnline } from '../lib/online'
import { useMe } from '../state/auth'
import { useLive, useLiveEvent } from '../state/live'
import { useToast } from '../state/toast'

const MAX_TEXT = 5000

/** Merge by id (newer copy wins), oldest first. */
function merge(prev: Message[], incoming: Message[]): Message[] {
  const byId = new Map(prev.map((m) => [m.id, m]))
  for (const m of incoming) byId.set(m.id, m)
  return [...byId.values()].sort((a, b) => a.at.localeCompare(b.at) || a.id - b.id)
}

/** Same for the conversation headers of each page. */
function mergeConversations(prev: ConversationInfo[], incoming: ConversationInfo[]): ConversationInfo[] {
  if (incoming.length === 0) return prev
  const byId = new Map(prev.map((c) => [c.id, c]))
  for (const c of incoming) byId.set(c.id, c)
  return [...byId.values()].sort((a, b) => a.opened_at.localeCompare(b.opened_at) || a.id - b.id)
}

type LoadState = 'loading' | 'ok' | 'not_found' | 'not_ready' | 'error'
type Action = 'claim' | 'release' | 'close'

export default function ChatPage() {
  const params = useParams()
  const id = Number(params.id)
  const location = useLocation()
  const me = useMe()
  const toast = useToast()
  const { resync } = useLive()

  const [ticket, setTicket] = useState<TicketDetail | null>(null)
  const [messages, setMessages] = useState<Message[]>([])
  const [conversations, setConversations] = useState<ConversationInfo[]>([])
  const [hasMore, setHasMore] = useState(false)
  const [state, setState] = useState<LoadState>('loading')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState<Action | null>(null)
  const [closing, setClosing] = useState(false)
  const [closeError, setCloseError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [loadingOlder, setLoadingOlder] = useState(false)
  const [text, setText] = useState('')
  const [sending, setSending] = useState(false)
  const [retrying, setRetrying] = useState<number | null>(null)
  const online = useOnline()
  const currentId = useRef(id)
  currentId.current = id

  // First load of a ticket (and again when the route switches to another ticket).
  useEffect(() => {
    let cancelled = false
    setTicket(null)
    setMessages([])
    setConversations([])
    setHasMore(false)
    setNotice(null)
    setClosing(false)
    setText(getDraft(id)) // a reply typed earlier on this ticket comes back (C4)
    setState('loading')
    if (!Number.isInteger(id) || id <= 0) {
      setState('not_found')
      return
    }
    Promise.all([api.ticket(id), api.messages(id)])
      .then(([t, page]) => {
        if (cancelled) return
        setTicket(t)
        setMessages(page.items)
        setConversations(page.conversations)
        setHasMore(page.has_more)
        setState('ok')
      })
      .catch((e: unknown) => {
        if (cancelled) return
        if (isApiError(e, 'not_found')) setState('not_found')
        else if (isApiError(e, 'not_ready')) setState('not_ready')
        else {
          setError(errorText(e))
          setState('error')
        }
      })
    return () => {
      cancelled = true
    }
  }, [id])

  const refreshTicket = useCallback(() => {
    api
      .ticket(id)
      .then((t) => {
        if (currentId.current === id) setTicket(t)
      })
      .catch(() => {
        // keep what we show; the next event or reconnect refetches
      })
  }, [id])

  const addPage = useCallback((page: MessagePage) => {
    setMessages((prev) => merge(prev, page.items))
    setConversations((prev) => mergeConversations(prev, page.conversations))
  }, [])

  const refreshMessages = useCallback(() => {
    // The contract has no "after" parameter: refetch the latest page and merge it in.
    api
      .messages(id)
      .then((page) => {
        if (currentId.current === id) addPage(page)
      })
      .catch(() => {})
  }, [id, addPage])

  useLiveEvent((ev) => {
    if (state !== 'ok') return
    if (ev.type === 'resync') {
      refreshTicket()
      refreshMessages()
      return
    }
    // The LINE name was fetched/changed. `ticket_id` is the customer's newest ticket, which may not be the
    // one open here (an older ticket of the same customer), so refetch either way: it is rare and cheap.
    if (ev.type === 'customer_updated') {
      refreshTicket()
      return
    }
    if (ev.ticket_id !== id) return
    if (ev.type === 'ticket_message') {
      refreshMessages()
      return
    }
    refreshTicket()
    if (ev.type === 'ticket_closed_by_customer') toast('ลูกค้ากลับไปคุยกับ AI เคสนี้ปิดอัตโนมัติ', 'alert')
    if (ev.type === 'customer_unreachable') refreshMessages()
  })

  const loadOlder = async () => {
    if (messages.length === 0) return
    setLoadingOlder(true)
    try {
      const page = await api.messages(id, messages[0].id)
      if (currentId.current !== id) return
      addPage(page)
      setHasMore(page.has_more)
    } catch (e) {
      toast(errorText(e), 'error')
    } finally {
      setLoadingOlder(false)
    }
  }

  const run = async (action: Action, call: () => Promise<TicketDetail>) => {
    setBusy(action)
    setNotice(null)
    try {
      const t = await call()
      if (currentId.current === id) setTicket(t)
    } catch (e) {
      if (isApiError(e, 'already_claimed')) {
        setNotice('มีคนรับเคสนี้แล้ว')
        refreshTicket()
        resync() // the inbox refreshes too
      } else {
        toast(errorText(e), 'error')
        if (isApiError(e, 'conflict')) refreshTicket()
      }
    } finally {
      setBusy(null)
    }
  }

  // Closing has its own handler: on a 400 (no reason typed, option just hidden…) or a network error the
  // dialog stays open with the message and what was typed; only a changed ticket (409) closes it.
  const closeTicket = async (disposition: string, note: string | null) => {
    setBusy('close')
    setNotice(null)
    setCloseError(null)
    try {
      const t = await api.close(id, disposition, note)
      if (currentId.current !== id) return
      setTicket(t)
      setClosing(false)
    } catch (e) {
      if (currentId.current !== id) return
      if (isApiError(e, 'conflict')) {
        toast(errorText(e), 'error')
        setClosing(false)
        refreshTicket()
      } else {
        setCloseError(errorText(e))
        if (isApiError(e, 'bad_request')) refreshDispositions()
      }
    } finally {
      setBusy(null)
    }
  }

  const openCloseDialog = () => {
    setCloseError(null)
    setClosing(true)
  }

  const send = async (e?: FormEvent) => {
    e?.preventDefault()
    const body = text.trim()
    if (!body || sending || !online) return
    setSending(true)
    try {
      const m = await api.send(id, body)
      if (currentId.current !== id) return
      setMessages((prev) => merge(prev, [m]))
      setDraft(id, '')
      setText('')
      if (m.send_status === 'failed') toast('ส่งไม่สำเร็จ ลูกค้าอาจบล็อกหรือเลิกติดตาม LINE', 'error')
    } catch (err) {
      toast(errorText(err), 'error')
      if (isApiError(err, 'conflict')) refreshTicket()
    } finally {
      setSending(false)
    }
  }

  const retry = async (m: Message) => {
    if (retrying !== null) return
    setRetrying(m.id)
    try {
      const sent = await api.retry(id, m.id)
      if (currentId.current !== id) return
      setMessages((prev) => merge(prev, [sent]))
      if (sent.send_status === 'failed') toast('ยังส่งไม่สำเร็จ ลูกค้าอาจบล็อกหรือเลิกติดตาม LINE หรือระบบหยุดส่งอยู่', 'error')
      else toast('ส่งแล้ว', 'info')
    } catch (err) {
      toast(errorText(err), 'error')
      if (isApiError(err, 'conflict')) {
        refreshTicket()
        refreshMessages()
      }
    } finally {
      setRetrying(null)
    }
  }

  // Keyboard shortcuts while not typing (W8): R = รับเคส, C = ปิดเคส. The Inbox has J / K and /.
  const keys = useRef({ claim: () => {}, close: () => {} })
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.ctrlKey || e.altKey || e.metaKey || e.repeat) return
      const el = e.target as HTMLElement | null
      if (el && (el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT', 'BUTTON'].includes(el.tagName))) return
      if (document.querySelector('[role="dialog"]')) return
      const k = e.key.toLowerCase()
      if (k === 'r') keys.current.claim()
      else if (k === 'c') keys.current.close()
      else return
      e.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  // no shortcut acts until this render reaches a loaded ticket (set below, after the early returns)
  keys.current = { claim: () => {}, close: () => {} }

  const onComposerKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    // Enter sends; Shift+Enter is a new line; ignore Enter while a Thai IME is composing
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault()
      void send()
    }
  }

  const back = (
    <Link to={`/${location.search}`} className="btn ghost back" aria-label="กลับไปที่รายการ">
      <BackIcon size={18} /> กลับ
    </Link>
  )

  if (state === 'loading') return <p className="loading pane-loading">กำลังโหลด…</p>
  if (state === 'not_ready') return <NotReady />
  if (state === 'not_found') {
    return (
      <div className="pane-center">
        {back}
        <EmptyState title="ไม่พบตั๋วนี้" hint="ตั๋วนี้อาจไม่มีอยู่ หรือไม่อยู่ในสาขาของคุณ" />
      </div>
    )
  }
  if (state === 'error' || !ticket) {
    return (
      <div className="pad">
        <div className="alert alert-error" role="alert">
          {error || 'โหลดไม่สำเร็จ'}
        </div>
      </div>
    )
  }

  const t = ticket
  const who = customerLabel(t.customer)
  const mine = t.status === 'assigned' && t.assignee?.id === me.id
  const closed = t.status === 'closed'
  // Why the composer is locked (null = you can type).
  let locked: string | null = null
  if (closed) locked = 'เคสนี้ปิดแล้ว อ่านได้อย่างเดียว'
  else if (t.status === 'open') locked = 'ยังตอบไม่ได้: กด "รับเคส" ก่อน แล้วจึงพิมพ์ตอบลูกค้าได้'
  else if (!mine) locked = `${t.assignee?.name ?? 'เจ้าหน้าที่คนอื่น'} ดูแลเคสนี้อยู่ คุณอ่านได้อย่างเดียว`

  const claim = () => void run('claim', () => api.claim(id))
  keys.current = {
    claim: () => {
      if (t.status === 'open' && busy === null && online) claim()
    },
    close: () => {
      if (mine && busy === null && online) openCloseDialog()
    },
  }

  return (
    <div className="chat">
      <div className="chat-main">
        <header className="chat-head">
          {back}
          <div className="chat-title">
            <h2 className="chat-name">
              <span className="chat-name-text" title={who.name}>
                {who.name}
              </span>
              {who.code && (
                <span className="cust-code" title="รหัสลูกค้า (คนเดียวกันใช้เลขเดิมทุกตั๋ว)">
                  ลูกค้า {who.code}
                </span>
              )}
            </h2>
            <div className="chat-sub">
              <StatusBadge status={t.status} />
              <span>ตั๋ว {ticketCode(t)}</span>
              <span title="สาขาที่ลูกค้าทักมา">· {t.store_name}</span>
              {t.assignee && !closed && <span>· ดูแลโดย {mine ? 'คุณ' : t.assignee.name}</span>}
            </div>
          </div>
          <div className="chat-actions">
            {t.status === 'open' && (
              <button type="button" className="btn primary" disabled={busy !== null || !online} onClick={claim}>
                {busy === 'claim' ? 'กำลังรับ…' : 'รับเคส'}
              </button>
            )}
            {mine && (
              <>
                <button
                  type="button"
                  className="btn secondary"
                  disabled={busy !== null || !online}
                  onClick={() => void run('release', () => api.release(id))}
                >
                  {busy === 'release' ? 'กำลังปล่อย…' : 'ปล่อยเคส'}
                </button>
                <button type="button" className="btn outline" disabled={busy !== null || !online} onClick={openCloseDialog}>
                  ปิดเคส
                </button>
              </>
            )}
          </div>
        </header>

        {t.handoff_reason && (
          <div className={`handoff-bar${t.handoff_reason === 'ai_failure' ? ' warn' : ''}`}>
            <b>{HANDOFF_LABEL[t.handoff_reason]}</b> · ส่งต่อพนักงานเมื่อ {formatDayTime(t.opened_at)}
          </div>
        )}
        {notice && (
          <div className="banner warn" role="status">
            {notice}
          </div>
        )}
        {closed && t.close_reason === 'user_resumed' && (
          <div className="banner info">ลูกค้ากลับไปคุยกับ AI แล้ว เคสนี้ปิดอัตโนมัติ</div>
        )}
        {closed && t.close_reason === 'timeout' && (
          <div className="banner info">เคสนี้ปิดอัตโนมัติเพราะไม่มีความเคลื่อนไหวนานเกินกำหนด</div>
        )}
        {!closed && t.unreachable && (
          <div className="banner bad">
            ติดต่อลูกค้าไม่ได้ (ลูกค้าบล็อกหรือเลิกติดตาม LINE) ข้อความที่ส่งจะไม่ถึงลูกค้า ปิดเคสเมื่อจัดการเสร็จ
          </div>
        )}

        <MessageList
          key={t.id}
          // A closed ticket shows only its own messages (owner's decision 2026-11-05); the API
          // already does this, the filter covers a ticket that closes while it is open here.
          messages={t.status === 'closed' ? messages.filter((m) => m.ticket_id === t.id) : messages}
          conversations={conversations}
          ticket={t}
          hasMore={hasMore}
          loadingOlder={loadingOlder}
          onLoadOlder={() => void loadOlder()}
          onRetry={mine && online ? (m) => void retry(m) : undefined}
          retrying={retrying}
        />

        <form className="composer" onSubmit={(e) => void send(e)}>
          {locked ? (
            <div className="composer-note locked" id="composer-note">
              <LockIcon size={16} />
              <span>{locked}</span>
              {t.status === 'open' && (
                <button type="button" className="btn primary small" disabled={busy !== null || !online} onClick={claim}>
                  {busy === 'claim' ? 'กำลังรับ…' : 'รับเคส'}
                </button>
              )}
            </div>
          ) : (
            <div className="composer-note" id="composer-note">
              <kbd>Enter</kbd> ส่ง · <kbd>Shift</kbd>+<kbd>Enter</kbd> ขึ้นบรรทัดใหม่
              {text.length > MAX_TEXT * 0.9 && (
                <span className="composer-count">
                  {text.length}/{MAX_TEXT}
                </span>
              )}
            </div>
          )}
          <div className="composer-row">
            <textarea
              value={text}
              onChange={(e) => {
                setText(e.target.value)
                setDraft(id, e.target.value)
              }}
              onKeyDown={onComposerKey}
              aria-label="ข้อความถึงลูกค้า"
              aria-describedby="composer-note"
              placeholder={locked ?? 'พิมพ์ข้อความถึงลูกค้า…'}
              disabled={!mine || sending}
              maxLength={MAX_TEXT}
              rows={2}
            />
            <button type="submit" className="btn primary send" disabled={!mine || sending || !online || !text.trim()}>
              <SendIcon size={18} />
              {sending ? 'กำลังส่ง…' : 'ส่ง'}
            </button>
          </div>
        </form>
      </div>

      <RightPanel key={t.id} ticket={t} me={me} onChanged={refreshTicket} />

      {closing && (
        <CloseDialog
          busy={busy === 'close'}
          error={closeError}
          onCancel={() => setClosing(false)}
          onConfirm={(d, note) => void closeTicket(d, note)}
        />
      )}
    </div>
  )
}
