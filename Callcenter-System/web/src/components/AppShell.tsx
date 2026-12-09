import { useEffect, useState, type ReactNode } from 'react'
import { Link, NavLink } from 'react-router-dom'
import { api } from '../api/endpoints'
import { useNow, usePresence } from '../lib/hooks'
import { useOnline } from '../lib/online'
import { useNewVersion } from '../lib/version'
import { askNotificationPermission, notificationPermission, type Permission } from '../lib/notify'
import { audioReady, onAudioStateChange, unlockAudio } from '../lib/sound'
import { useAlerts } from '../state/alerts'
import { ROLE_LABEL } from '../lib/roles'
import { useAuth, useMe } from '../state/auth'
import { useLive } from '../state/live'
import { BrandLogo, ThemeToggle } from './Ui'

const SESSION_WARN_MS = 10 * 60_000
const ME_REFRESH_MS = 60_000

export default function AppShell({ children }: { children: ReactNode }) {
  const me = useMe()
  const { logout, setMe } = useAuth()
  const { status } = useLive()
  const { counts, waitingCount, waitingMore, overdue, notReady } = useAlerts()
  const online = useOnline()
  const newVersion = useNewVersion()
  const now = useNow(15_000)
  const [permission, setPermission] = useState<Permission>(notificationPermission)
  const [soundOk, setSoundOk] = useState(audioReady)

  usePresence(true)

  // /api/me again every minute: the "sending paused" banner follows the switch (P-03g)
  useEffect(() => {
    const t = window.setInterval(() => {
      api.me().then(setMe).catch(() => {
        // a 401 is handled by the client (login page); anything else: try next minute
      })
    }, ME_REFRESH_MS)
    return () => window.clearInterval(t)
  }, [setMe])

  const msLeft = new Date(me.session_expires_at).getTime() - now
  const minutesLeft = Math.max(1, Math.ceil(msLeft / 60_000))
  useEffect(() => onAudioStateChange(() => setSoundOk(audioReady())), [])

  const roleLabel = ROLE_LABEL[me.role]
  const department = me.department?.trim() || 'ไม่ระบุแผนก'
  const office = me.office?.trim() || ''

  const doLogout = () => {
    logout().catch(() => {
      // the session is dropped locally either way
    })
  }

  return (
    <div className="shell">
      <header className="topbar">
        {/* Who is logged in, top-left (owner's request): name, role, department from AD. */}
        <div
          className="who who-main"
          title={[me.name, department, office].filter(Boolean).join('\n')}
          aria-label={`ผู้ใช้งาน ${me.name} ${roleLabel} แผนก ${department}`}
        >
          <span className="avatar" aria-hidden="true">
            {me.name.trim().charAt(0) || '?'}
          </span>
          <span className="who-text">
            <span className="who-line">
              <span className="who-name">{me.name}</span>
              <span className="who-badge">{roleLabel}</span>
            </span>
            <span className="who-dept">
              {department}
              {office ? ` · ${office}` : ''}
            </span>
          </span>
        </div>
        <Link to="/" className="brand" aria-label="แชทลูกค้า หน้าแรก">
          <BrandLogo />
          <span className="brand-name">แชทลูกค้า</span>
        </Link>
        <nav className="topnav" aria-label="เมนูหลัก">
          <NavLink to="/" end>
            กล่องข้อความ
            {waitingCount > 0 && (
              <span className="count" aria-label={`รอรับ ${waitingCount}${waitingMore ? ' ขึ้นไป' : ''} ราย`}>
                {waitingCount}
                {waitingMore ? '+' : ''}
              </span>
            )}
          </NavLink>
          {me.role === 'admin' && <NavLink to="/admin">ผู้ดูแลระบบ</NavLink>}
        </nav>
        <div className="topbar-right">
          {counts && (
            <span className="work-count" title="เคสที่คุณรับอยู่ · ลูกค้าที่รอรับในสาขาของคุณ">
              รับอยู่ <b>{counts.mine}</b> · รอรับ <b>{counts.waiting}</b>
            </span>
          )}
          <Link to="/help" className="btn ghost">
            คู่มือ
          </Link>
          <ThemeToggle />
          <button type="button" className="btn ghost" onClick={doLogout}>
            ออกจากระบบ
          </button>
        </div>
      </header>

      {!online && (
        <div className="banner bad" role="alert">
          ไม่มีอินเทอร์เน็ต · ปุ่มรับเคสและส่งข้อความจะกดได้อีกเมื่อกลับมาออนไลน์
        </div>
      )}
      {online && status === 'down' && !notReady && (
        <div className="banner warn">การเชื่อมต่อสดหลุด กำลังเชื่อมต่อใหม่…</div>
      )}
      {me.sending_paused && (
        <div className="banner bad" role="alert">
          ระบบหยุดส่งข้อความถึงลูกค้าชั่วคราว · ข้อความที่ตอบจะขึ้น "ส่งไม่สำเร็จ" · ข้อความของลูกค้ายังเข้ามาตามปกติ
        </div>
      )}
      {msLeft <= SESSION_WARN_MS && (
        <div className="banner warn" role="status">
          อีก {minutesLeft} นาทีจะออกจากระบบอัตโนมัติ · ส่งข้อความที่พิมพ์ค้างไว้ก่อน แล้วเข้าสู่ระบบใหม่
        </div>
      )}
      {newVersion && (
        <div className="banner info">
          ระบบมีเวอร์ชันใหม่{' '}
          <button
            type="button"
            className="linklike"
            // the browser asks first if a reply is still typed (lib/drafts, beforeunload)
            onClick={() => window.location.reload()}
          >
            รีเฟรชหน้า
          </button>
        </div>
      )}
      {me.role === 'admin' && overdue.length > 0 && (
        <div className="banner bad" role="alert">
          มีลูกค้ารอเกินเวลาและยังไม่มีคนรับ {overdue.length} ราย{' '}
          <Link to={`/tickets/${overdue[0].id}`}>เปิดรายการแรก</Link>
        </div>
      )}
      {!soundOk && (
        <div className="banner info">
          เบราว์เซอร์ยังไม่อนุญาตให้เล่นเสียง{' '}
          <button type="button" className="linklike" onClick={unlockAudio}>
            คลิกเพื่อเปิดเสียงเตือน
          </button>
        </div>
      )}
      {permission === 'default' && (
        <div className="banner info">
          เปิดการแจ้งเตือนของเบราว์เซอร์ เพื่อให้รู้เมื่อมีลูกค้าใหม่ตอนที่ไม่ได้ดูหน้านี้{' '}
          <button
            type="button"
            className="linklike"
            onClick={() => void askNotificationPermission().then(setPermission)}
          >
            เปิดการแจ้งเตือน
          </button>
        </div>
      )}
      {permission === 'denied' && (
        <div className="banner info">
          การแจ้งเตือนของเบราว์เซอร์ถูกปิดไว้ ถ้าต้องการให้เตือนตอนแท็บอยู่เบื้องหลัง ให้เปิดในการตั้งค่าเว็บไซต์ของเบราว์เซอร์
        </div>
      )}

      <main className="content">{children}</main>
    </div>
  )
}
