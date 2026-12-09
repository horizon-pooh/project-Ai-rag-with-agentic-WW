// Small shared UI pieces: status badge, empty state, theme toggle.
import type { ReactNode } from 'react'
import type { TicketStatus } from '../api/types'
import { STATUS_LABEL } from '../lib/format'
import { useTheme } from '../lib/theme'
import { InboxIcon, MoonIcon, SunIcon } from './Icons'

const STATUS_CLASS: Record<TicketStatus, string> = {
  open: 'badge-waiting',
  assigned: 'badge-assigned',
  closed: 'badge-closed',
}

/** Colour + text, never colour alone. */
export function StatusBadge({ status }: { status: TicketStatus }) {
  return <span className={`badge ${STATUS_CLASS[status]}`}>{STATUS_LABEL[status]}</span>
}

export function EmptyState({ title, hint, icon }: { title: string; hint?: ReactNode; icon?: ReactNode }) {
  return (
    <div className="empty-state">
      <div className="empty-icon">{icon ?? <InboxIcon size={28} />}</div>
      <p className="empty-title">{title}</p>
      {hint && <p className="empty-hint">{hint}</p>}
    </div>
  )
}

// Text wordmark: teal background, white "Chat", amber "AI". Change it to your own logo here.
export function BrandLogo({ size = 'md' }: { size?: 'md' | 'lg' }) {
  return (
    <span className={`logo logo-${size}`} aria-hidden="true">
      <span className="logo-word">
        <span className="logo-a">Chat</span>
        <span className="logo-b">AI</span>
      </span>
    </span>
  )
}

export function ThemeToggle() {
  const [theme, toggle] = useTheme()
  const label = theme === 'dark' ? 'เปลี่ยนเป็นโหมดสว่าง' : 'เปลี่ยนเป็นโหมดมืด'
  return (
    <button type="button" className="btn icon-btn" onClick={toggle} aria-label={label} title={label}>
      {theme === 'dark' ? <SunIcon /> : <MoonIcon />}
    </button>
  )
}
