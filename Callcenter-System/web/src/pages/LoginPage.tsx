import { useEffect, useState, type FormEvent } from 'react'
import { ApiError } from '../api/client'
import { api } from '../api/endpoints'
import type { AuthDomain } from '../api/types'
import { askNotificationPermission } from '../lib/notify'
import { useAuth } from '../state/auth'
import { BrandLogo, ThemeToggle } from '../components/Ui'

const DOMAIN_KEY = 'lc.domain'

function loginErrorText(e: unknown): string {
  if (!(e instanceof ApiError)) return 'เกิดข้อผิดพลาดที่ไม่คาดคิด'
  switch (e.code) {
    case 'invalid_credentials':
      return 'ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง'
    case 'not_allowed':
      // no role yet, or blocked: the server says which
      return e.serverMessage ?? 'บัญชียังไม่ได้รับสิทธิ์ใช้งาน ติดต่อผู้ดูแลระบบ'
    case 'ad_unavailable':
      return 'ติดต่อระบบบัญชีบริษัทไม่ได้ ลองใหม่ภายหลัง'
    case 'throttled': {
      const s = e.retryAfter
      const wait = !s
        ? ' รอสักครู่แล้วลองใหม่'
        : s < 60
          ? ` รอประมาณ ${s} วินาทีแล้วลองใหม่`
          : ` รอประมาณ ${Math.ceil(s / 60)} นาทีแล้วลองใหม่`
      return `ใส่รหัสผิดหลายครั้ง${wait} (กันบัญชี AD ถูกล็อก)`
    }
    case 'bad_request':
      return 'กรอกชื่อผู้ใช้และรหัสผ่านให้ครบ'
    case 'network':
      return 'ติดต่อเซิร์ฟเวอร์ไม่ได้ ตรวจสอบเครือข่ายแล้วลองใหม่'
    default:
      return `เข้าสู่ระบบไม่สำเร็จ (${e.status})`
  }
}

export default function LoginPage() {
  const { login, sessionEnded } = useAuth()
  const [domains, setDomains] = useState<AuthDomain[]>([])
  const [domainsFailed, setDomainsFailed] = useState(false)
  const [domain, setDomain] = useState(() => localStorage.getItem(DOMAIN_KEY) ?? '')
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<{ text: string; detail: string | null } | null>(null)

  useEffect(() => {
    api
      .domains()
      .then((list) => {
        setDomains(list)
        setDomain((d) => (list.some((x) => x.key === d) ? d : (list[0]?.key ?? '')))
      })
      .catch(() => setDomainsFailed(true))
  }, [])

  const typedDomain = username.includes('\\')

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (!username.trim() || !password) {
      setError({ text: 'กรอกชื่อผู้ใช้และรหัสผ่านให้ครบ', detail: null })
      return
    }
    setBusy(true)
    setError(null)
    try {
      await login(domain, username.trim(), password)
      localStorage.setItem(DOMAIN_KEY, domain)
      // usually still within the click's user activation, so the browser shows the prompt;
      // if not, the header offers a button for it
      void askNotificationPermission()
    } catch (err) {
      const text = loginErrorText(err)
      const server = err instanceof ApiError ? err.serverMessage : null
      setError({ text, detail: server && server !== text ? server : null })
      setPassword('')
      setBusy(false)
    }
  }

  return (
    <main className="login">
      <div className="login-theme">
        <ThemeToggle />
      </div>
      <form className="card login-card" onSubmit={(e) => void submit(e)}>
        <div className="login-brand">
          <BrandLogo size="lg" />
          <span className="login-app">
            แชทลูกค้า LINE OA
            <br />
            สำหรับพนักงาน
          </span>
        </div>
        <h1>เข้าสู่ระบบ</h1>
        <p className="muted login-sub">ใช้บัญชีบริษัท (AD) · ระบบไม่เก็บรหัสผ่าน</p>

        {sessionEnded && !error && (
          <div className="alert alert-info" role="status">
            หมดเวลาใช้งาน หรือออกจากระบบจากแท็บอื่นแล้ว กรุณาเข้าสู่ระบบใหม่
          </div>
        )}
        {error && (
          <div className="alert alert-error" role="alert">
            <strong>{error.text}</strong>
            {error.detail && <div className="detail">{error.detail}</div>}
          </div>
        )}

        <label htmlFor="domain">โดเมน</label>
        <select id="domain" value={domain} onChange={(e) => setDomain(e.target.value)} disabled={typedDomain}>
          {domains.map((d) => (
            <option key={d.key} value={d.key}>
              {d.label}
            </option>
          ))}
        </select>
        {domainsFailed && <p className="hint">โหลดรายชื่อโดเมนไม่ได้ พิมพ์ชื่อผู้ใช้แบบ DOMAIN\username แทนได้</p>}
        {typedDomain && <p className="hint">ใช้โดเมนที่พิมพ์ไว้ในชื่อผู้ใช้</p>}

        <label htmlFor="username">ชื่อผู้ใช้ (หรือ DOMAIN\username)</label>
        <input
          id="username"
          value={username}
          onChange={(e) => setUsername(e.target.value)}
          autoComplete="username"
          autoFocus
          required
        />

        <label htmlFor="password">รหัสผ่าน</label>
        <input
          id="password"
          type="password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          autoComplete="current-password"
          required
        />

        <button type="submit" className="btn primary block lg" disabled={busy}>
          {busy ? 'กำลังตรวจสอบ…' : 'เข้าสู่ระบบ'}
        </button>
      </form>
    </main>
  )
}
