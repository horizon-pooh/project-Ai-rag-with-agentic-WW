import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { ConversationInfo, ConversationTicket, Disposition, Media, Message, TicketDetail } from '../api/types'
import { dispositionLabel, shortenNote, useDispositions } from '../lib/dispositions'
import { SENDER_LABEL, STATUS_LABEL, formatDayTime, formatTime, formatTimeRange, ticketCode } from '../lib/format'
import ImageViewer from './ImageViewer'

interface Props {
  messages: Message[]
  conversations: ConversationInfo[]
  /** the ticket being viewed: its segment is highlighted and always open (its header uses this fresh copy) */
  ticket: TicketDetail
  hasMore: boolean
  loadingOlder: boolean
  onLoadOlder: () => void
  /** set when the viewer may send a failed staff reply again (the assignee, C1) */
  onRetry?: (m: Message) => void
  /** id of the message being sent again, or null */
  retrying?: number | null
}

/** A run of consecutive messages from one conversation and one ticket (ticketId null = AI-only chat). */
interface Segment {
  key: string
  conversationId: number
  ticketId: number | null
  messages: Message[]
}

/**
 * Cut the (oldest first) list wherever the conversation or the ticket changes.
 * Keys stay stable when older pages are prepended or new messages appended, so open/closed state sticks:
 * a ticket's messages are one run (`t<id>`); an AI run is named after the ticket before it in the same conversation.
 */
function buildSegments(messages: Message[]): Segment[] {
  const out: Segment[] = []
  const lastTicketInConv = new Map<number, number>()
  for (const m of messages) {
    const cur = out[out.length - 1]
    if (cur && cur.conversationId === m.conversation_id && cur.ticketId === m.ticket_id) {
      cur.messages.push(m)
      continue
    }
    let key: string
    if (m.ticket_id !== null) {
      key = `t${m.ticket_id}`
      lastTicketInConv.set(m.conversation_id, m.ticket_id)
    } else {
      key = `ai-c${m.conversation_id}-after-${lastTicketInConv.get(m.conversation_id) ?? 'start'}`
    }
    // Defensive: never reuse a key (a ticket split by another stretch would otherwise collide).
    if (out.some((s) => s.key === key)) key = `${key}-m${m.id}`
    out.push({ key, conversationId: m.conversation_id, ticketId: m.ticket_id, messages: [m] })
  }
  return out
}

function findTicket(conversations: ConversationInfo[], ticketId: number): ConversationTicket | null {
  for (const c of conversations) {
    const t = c.tickets.find((x) => x.id === ticketId)
    if (t) return t
  }
  return null
}

function closedText(t: ConversationTicket): string {
  if (t.status !== 'closed') return STATUS_LABEL[t.status]
  switch (t.close_reason) {
    case 'staff_closed':
      return `ปิดโดย ${t.assignee?.name ?? 'เจ้าหน้าที่'}`
    case 'user_resumed':
      return 'ปิดเพราะลูกค้ากลับไปคุยกับ AI'
    case 'timeout':
      return 'ระบบปิดเอง (ไม่มีความเคลื่อนไหว)'
    default:
      return 'ปิดแล้ว'
  }
}

/** `full` = the whole close note (for the tooltip) when the header shows it shortened. */
interface SegmentTitle {
  text: string
  full: string | null
}

function segmentTitle(
  seg: Segment,
  viewed: TicketDetail,
  conversations: ConversationInfo[],
  dispositions: Disposition[] | null,
): SegmentTitle {
  const first = seg.messages[0]
  const last = seg.messages[seg.messages.length - 1]
  if (seg.ticketId === null) return { text: `คุยกับ AI · ${formatDayTime(first.at)}`, full: null }
  const current = seg.ticketId === viewed.id
  if (current && viewed.status !== 'closed') return { text: `ตั๋ว ${ticketCode(viewed)} · ปัจจุบัน`, full: null }
  const info = current ? viewed : findTicket(conversations, seg.ticketId)
  const parts = [`ตั๋ว ${ticketCode(info ?? { id: seg.ticketId })}`]
  if (current) parts.push('ตั๋วที่เปิดดูอยู่')
  parts.push(formatTimeRange(info?.opened_at ?? first.at, info ? info.closed_at : last.at))
  let full: string | null = null
  if (info) {
    let disp = ''
    if (info.disposition) {
      const label = dispositionLabel(info.disposition, dispositions)
      const note = info.close_note?.trim()
      disp = note ? ` (${label}: ${shortenNote(note)})` : ` (${label})`
      if (note) full = `${label}: ${note}`
    }
    parts.push(closedText(info) + disp)
  }
  return { text: parts.join(' · '), full }
}

/** Messages oldest first, grouped by conversation and ticket. Key it by ticket id. */
export default function MessageList({
  messages,
  conversations,
  ticket,
  hasMore,
  loadingOlder,
  onLoadOlder,
  onRetry,
  retrying = null,
}: Props) {
  const { items: dispositions } = useDispositions()
  const [opened, setOpened] = useState<ReadonlySet<string>>(() => new Set())
  const [viewing, setViewing] = useState<string | null>(null)
  const box = useRef<HTMLDivElement>(null)
  const stickToBottom = useRef(true)
  // distance from the bottom saved before "load older", so prepended messages do not move the view
  const anchor = useRef<number | null>(null)

  const segments = useMemo(() => buildSegments(messages), [messages])
  const firstId = messages.length > 0 ? messages[0].id : null
  const lastId = messages.length > 0 ? messages[messages.length - 1].id : null

  useLayoutEffect(() => {
    const el = box.current
    if (!el || loadingOlder || anchor.current === null) return
    el.scrollTop = el.scrollHeight - anchor.current
    anchor.current = null
  }, [firstId, loadingOlder])

  // Follow new messages when the reader is already at the bottom.
  useLayoutEffect(() => {
    const el = box.current
    if (el && stickToBottom.current) el.scrollTop = el.scrollHeight
  }, [lastId])

  const onScroll = () => {
    const el = box.current
    if (el) stickToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80
  }

  const loadOlder = () => {
    const el = box.current
    if (el) anchor.current = el.scrollHeight - el.scrollTop
    onLoadOlder()
  }

  const toggle = (key: string) =>
    setOpened((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })

  const closeViewer = useCallback(() => setViewing(null), [])

  return (
    <div className="messages" ref={box} onScroll={onScroll}>
      {hasMore && (
        <button type="button" className="btn secondary small center" disabled={loadingOlder} onClick={loadOlder}>
          {loadingOlder ? 'กำลังโหลด…' : 'โหลดข้อความก่อนหน้า'}
        </button>
      )}

      {segments.map((seg) => {
        const current = seg.ticketId === ticket.id
        const open = current || opened.has(seg.key)
        const bodyId = `seg-${seg.key}`
        const n = seg.messages.length
        const title = segmentTitle(seg, ticket, conversations, dispositions)
        return (
          <section key={seg.key} className={`seg${current ? ' seg-current' : ' seg-past'}`}>
            <div className="seg-head">
              <span className="seg-title" title={title.full ?? undefined}>
                {title.text}
              </span>
              {!current && (
                <button
                  type="button"
                  className="seg-toggle"
                  aria-expanded={open}
                  aria-controls={open ? bodyId : undefined}
                  onClick={() => toggle(seg.key)}
                >
                  {open ? `ซ่อน ${n} ข้อความ` : `แสดง ${n} ข้อความ`}
                </button>
              )}
            </div>
            {open && (
              <div className="seg-body" id={bodyId}>
                {seg.messages.map((m) => (
                  <Bubble key={m.id} m={m} onView={setViewing} onRetry={onRetry} retrying={retrying === m.id} />
                ))}
              </div>
            )}
          </section>
        )
      })}

      {messages.length === 0 && <p className="empty">ยังไม่มีข้อความ</p>}
      {viewing && <ImageViewer url={viewing} onClose={closeViewer} />}
    </div>
  )
}

interface BubbleProps {
  m: Message
  onView: (url: string) => void
  onRetry?: (m: Message) => void
  retrying: boolean
}

function Bubble({ m, onView, onRetry, retrying }: BubbleProps) {
  const failed = m.send_status === 'failed'
  const media = m.media
  // The "(รูปภาพ)" label only stands in for the media: drop it when a media box is shown.
  const showText = !media || m.message_type === 'text'
  return (
    <div className={`msg msg-${m.sender_type}${failed ? ' failed' : ''}`}>
      <div className="msg-meta">
        {m.sender_name ?? SENDER_LABEL[m.sender_type]} · {formatTime(m.at)}
      </div>
      {media && <MediaView key={m.id} media={media} onView={onView} />}
      {showText && <div className="msg-text">{m.text}</div>}
      {failed && (
        <span className="msg-failed">
          <span className="badge badge-danger">ส่งไม่สำเร็จ</span>
          {onRetry && m.sender_type === 'staff' && (
            <button type="button" className="btn outline small" disabled={retrying} onClick={() => onRetry(m)}>
              {retrying ? 'กำลังส่ง…' : 'ส่งอีกครั้ง'}
            </button>
          )}
        </span>
      )}
    </div>
  )
}

const KIND_LABEL: Record<Media['kind'], string> = {
  image: 'รูปภาพ',
  video: 'วิดีโอ',
  audio: 'ข้อความเสียง',
  file: 'ไฟล์',
  sticker: 'สติกเกอร์',
  location: 'ตำแหน่ง',
}

type Problem = 'gone' | 'processing' | 'too_large' | 'failed'

const PROBLEM_TEXT: Record<Problem, string> = {
  gone: 'LINE ลบไฟล์นี้แล้ว ดูไม่ได้อีก',
  processing: 'LINE กำลังเตรียมไฟล์',
  too_large: 'ไฟล์ใหญ่เกินที่ระบบเปิดได้',
  failed: 'เปิดไฟล์ไม่ได้',
}

function problemOf(status: number): Problem {
  if (status === 410) return 'gone'
  if (status === 409) return 'processing'
  if (status === 413) return 'too_large'
  return 'failed'
}

/** Why a media URL did not load: asks once for the status only (the body is not read). */
async function mediaProblem(url: string): Promise<Problem> {
  const ctrl = new AbortController()
  try {
    const r = await fetch(url, { credentials: 'same-origin', cache: 'no-store', signal: ctrl.signal })
    ctrl.abort()
    return problemOf(r.status)
  } catch {
    return 'failed'
  }
}

function formatSize(bytes: number | null): string {
  if (bytes === null) return ''
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

/**
 * A customer's media, kept as a link only (nothing stored on our side): the browser loads it from
 * our API, which asks LINE at that moment. LINE deletes content after a while: then "LINE ลบไฟล์นี้แล้ว".
 */
function MediaView({ media, onView }: { media: Media; onView: (url: string) => void }) {
  const [problem, setProblem] = useState<Problem | null>(null)
  const [attempt, setAttempt] = useState(0)
  const [busy, setBusy] = useState(false)
  const label = KIND_LABEL[media.kind]
  const url = media.content_url

  const onError = (src: string) => {
    if (media.kind === 'sticker') {
      setProblem('failed') // the sticker image server is not LINE's documented API: show the label
      return
    }
    void mediaProblem(src).then(setProblem)
  }

  // A location: shown as text only, nothing to open (no map link: it would send the customer's
  // position to the map provider).
  if (media.kind === 'location') {
    const loc = media.location
    const coords =
      loc && loc.latitude !== null && loc.longitude !== null ? `${loc.latitude}, ${loc.longitude}` : null
    return (
      <div className="msg-location">
        <div className="msg-location-label">{label}</div>
        {loc?.title && <div>{loc.title}</div>}
        {loc?.address && <div>{loc.address}</div>}
        {coords && <div className="msg-location-coords">{coords}</div>}
      </div>
    )
  }

  // No link: sent from outside LINE (never opened, by us or the browser: DESIGN §12) or nothing to open.
  if (!url) return <div className="msg-image-box">{label} — (ไฟล์จากแอปอื่น เปิดไม่ได้)</div>

  if (problem) {
    if (media.kind === 'sticker') return <div className="msg-sticker-label">(สติกเกอร์)</div>
    return (
      <div className="msg-image-box">
        {label} — {PROBLEM_TEXT[problem]}
        {problem !== 'gone' && problem !== 'too_large' && (
          <button
            type="button"
            className="btn secondary small"
            onClick={() => {
              setProblem(null)
              setAttempt((n) => n + 1)
            }}
          >
            ลองใหม่
          </button>
        )}
      </div>
    )
  }

  // `try` in the query string makes the browser ask again after "ลองใหม่" (answers are no-store anyway).
  const src = (u: string) => (attempt ? `${u}${u.includes('?') ? '&' : '?'}try=${attempt}` : u)

  switch (media.kind) {
    case 'image': {
      const thumb = src(media.preview_url ?? url)
      return (
        <button type="button" className="msg-image" aria-label="รูปจากลูกค้า (กดเพื่อดูขนาดเต็ม)" onClick={() => onView(url)}>
          <img src={thumb} alt="รูปจากลูกค้า" loading="lazy" onError={() => onError(thumb)} />
        </button>
      )
    }
    case 'video':
      return (
        <video
          className="msg-video"
          controls
          preload="none"
          poster={media.preview_url ? src(media.preview_url) : undefined}
          src={src(url)}
          onError={() => onError(src(url))}
        >
          วิดีโอจากลูกค้า
        </video>
      )
    case 'audio':
      return <audio className="msg-audio" controls preload="none" src={src(url)} onError={() => onError(src(url))} />
    case 'sticker':
      return <img className="msg-sticker" src={src(url)} alt="สติกเกอร์" loading="lazy" onError={() => onError(src(url))} />
    case 'file':
      return (
        <div className="msg-image-box msg-file">
          <span className="msg-file-name">{media.file_name ?? 'ไฟล์จากลูกค้า'}</span>
          {media.file_size !== null && <span className="msg-image-why">{formatSize(media.file_size)}</span>}
          <button
            type="button"
            className="btn secondary small"
            disabled={busy}
            onClick={() => {
              // Ask first, so a deleted file shows our message instead of an error page.
              setBusy(true)
              fetch(src(url), { credentials: 'same-origin', cache: 'no-store' })
                .then(async (r) => {
                  if (!r.ok) {
                    setProblem(problemOf(r.status))
                    return
                  }
                  const blob = await r.blob()
                  const href = URL.createObjectURL(blob)
                  const a = document.createElement('a')
                  a.href = href
                  a.download = media.file_name ?? 'file'
                  a.click()
                  setTimeout(() => URL.revokeObjectURL(href), 10_000)
                })
                .catch(() => setProblem('failed'))
                .finally(() => setBusy(false))
            }}
          >
            {busy ? 'กำลังโหลด…' : 'ดาวน์โหลด'}
          </button>
        </div>
      )
  }
}
