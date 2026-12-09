import { useAuth, useMe } from '../state/auth'
import { BrandLogo, EmptyState, ThemeToggle } from './Ui'

/**
 * What a `dev` sees (DESIGN §8 "สิทธิ์ตาม role"): no Inbox, no live ticket events, no customer data.
 * The system dashboard comes later; until then this page says so.
 */
export default function DevHome() {
  const me = useMe()
  const { logout } = useAuth()
  const department = me.department?.trim() || 'ไม่ระบุแผนก'

  return (
    <div className="shell">
      <header className="topbar">
        <div className="who who-main" aria-label={`ผู้ใช้งาน ${me.name} dev แผนก ${department}`}>
          <span className="avatar" aria-hidden="true">
            {me.name.trim().charAt(0) || '?'}
          </span>
          <span className="who-text">
            <span className="who-line">
              <span className="who-name">{me.name}</span>
              <span className="who-badge">dev</span>
            </span>
            <span className="who-dept">{department}</span>
          </span>
        </div>
        <span className="brand">
          <BrandLogo />
          <span className="brand-name">แชทลูกค้า</span>
        </span>
        <nav className="topnav" aria-label="เมนูหลัก" />
        <div className="topbar-right">
          <ThemeToggle />
          <button type="button" className="btn ghost" onClick={() => void logout().catch(() => undefined)}>
            ออกจากระบบ
          </button>
        </div>
      </header>
      <main className="content">
        <div className="page-center">
          <EmptyState
            title="Dashboard ระบบ ยังไม่เปิดใช้งาน"
            hint="บัญชี dev ดูได้เฉพาะสถานะของระบบ ไม่เห็นแชทหรือข้อมูลลูกค้า หน้านี้จะแสดง Dashboard เมื่อสร้างเสร็จ"
          />
        </div>
      </main>
    </div>
  )
}
