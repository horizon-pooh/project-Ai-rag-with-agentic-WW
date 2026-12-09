import { useCallback, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { isApiError } from '../api/client'
import { api } from '../api/endpoints'
import type { RoleFilter, RoleSource, StaffQuery, StaffRow, StoreRef } from '../api/types'
import { SearchIcon } from '../components/Icons'
import RoleDialog, { type RoleChoice } from '../components/RoleDialog'
import { EmptyState } from '../components/Ui'
import { errorText, formatDateTime } from '../lib/format'
import { useDebounced } from '../lib/hooks'
import { SOURCE_LABEL, roleBadgeClass, roleLabel } from '../lib/roles'
import { useMe } from '../state/auth'
import { useToast } from '../state/toast'

/** Which admin tab this list is: all staff, people without a role, or admin + dev. */
export type StaffView = 'all' | 'pending' | 'special'

const VIEW: Record<StaffView, { title: string; intro: string; role: RoleFilter | null; empty: string }> = {
  all: {
    title: 'พนักงาน',
    intro:
      'ทุกคนที่เคยเข้าสู่ระบบด้วยบัญชี AD เรียงตามเข้าระบบล่าสุด · user ได้อัตโนมัติจากกฎแผนก ส่วน admin และ dev ตั้งที่นี่ทีละคน · เปลี่ยนสิทธิ์แล้วคนนั้นจะถูกออกจากระบบทันที',
    role: null,
    empty: 'ไม่พบพนักงานตามเงื่อนไขนี้',
  },
  pending: {
    title: 'รอกำหนดสิทธิ์',
    intro:
      'คนที่เข้าสู่ระบบด้วย AD ได้ แต่ยังไม่มีสิทธิ์ (แผนกไม่อยู่ในกฎ หรือสาขายังไม่เปิดใช้งาน) · ถ้าเป็นทั้งแผนกให้เพิ่มกฎในแท็บ "กฎอัตโนมัติ" ถ้าเป็นรายคนกด "เปลี่ยนสิทธิ์"',
    role: 'none',
    empty: 'ไม่มีคนรอกำหนดสิทธิ์',
  },
  special: {
    title: 'สิทธิ์พิเศษ',
    intro: 'คนที่เป็น admin หรือ dev ทั้งหมด (ให้ได้ทีละคนเท่านั้น ไม่มีกฎใดให้สิทธิ์นี้อัตโนมัติ)',
    role: 'special',
    empty: 'ยังไม่มี admin หรือ dev',
  },
}

export default function AdminPage({ view = 'all' }: { view?: StaffView }) {
  const me = useMe()
  const toast = useToast()
  const cfg = VIEW[view]

  const [q, setQ] = useState('')
  const [storeId, setStoreId] = useState<string | null>(null)
  const [role, setRole] = useState<RoleFilter | null>(null)
  const [source, setSource] = useState<RoleSource | null>(null)
  const [active, setActive] = useState<boolean | null>(null)
  const debouncedQ = useDebounced(q, 300)

  const [stores, setStores] = useState<StoreRef[]>([])
  const [rows, setRows] = useState<StaffRow[] | null>(null)
  const [next, setNext] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loadingMore, setLoadingMore] = useState(false)
  const [busyId, setBusyId] = useState<number | null>(null)
  const [editing, setEditing] = useState<StaffRow | null>(null)
  const [dialogError, setDialogError] = useState<string | null>(null)
  const seq = useRef(0)

  const query: StaffQuery = { q: debouncedQ, store_id: storeId, role: cfg.role ?? role, source, active }
  const queryKey = JSON.stringify(query)

  const load = useCallback(() => {
    const mine = ++seq.current
    setError(null)
    setRows(null)
    api
      .staff(JSON.parse(queryKey) as StaffQuery)
      .then((p) => {
        if (mine !== seq.current) return // a newer search answered first
        setRows(p.items)
        setNext(p.next_cursor)
      })
      .catch((e: unknown) => mine === seq.current && setError(errorText(e)))
  }, [queryKey])
  useEffect(load, [load])

  useEffect(() => {
    api
      .stores()
      .then(setStores)
      .catch(() => setStores([]))
  }, [])

  const loadMore = () => {
    if (!next) return
    const mine = seq.current
    setLoadingMore(true)
    api
      .staff(query, next)
      .then((p) => {
        if (mine !== seq.current) return
        setRows((rs) => [...(rs ?? []), ...p.items.filter((i) => !(rs ?? []).some((r) => r.id === i.id))])
        setNext(p.next_cursor)
      })
      .catch((e: unknown) => toast(errorText(e), 'error'))
      .finally(() => setLoadingMore(false))
  }

  const replace = (updated: StaffRow) => {
    // drop the row from a filtered tab it no longer belongs to (e.g. "pending" after a role is given)
    const stillFits =
      (cfg.role !== 'none' || updated.role === null) &&
      (cfg.role !== 'special' || updated.role === 'admin' || updated.role === 'dev')
    setRows((rs) =>
      (rs ?? []).flatMap((r) => (r.id !== updated.id ? [r] : stillFits ? [updated] : [])),
    )
  }

  const toggleBlock = async (row: StaffRow) => {
    const blocking = row.active
    const ok = window.confirm(
      blocking
        ? `บล็อก ${row.name}? คนนี้จะถูกออกจากระบบทันทีและเข้าสู่ระบบไม่ได้จนกว่าจะปลดบล็อก`
        : `ปลดบล็อก ${row.name}?`,
    )
    if (!ok) return
    setBusyId(row.id)
    try {
      replace(await (blocking ? api.block(row.id) : api.unblock(row.id)))
    } catch (e) {
      toast(isApiError(e, 'conflict') ? (e.serverMessage ?? 'บล็อกบัญชีของตัวเองไม่ได้') : errorText(e), 'error')
    } finally {
      setBusyId(null)
    }
  }

  const changeRole = async (choice: RoleChoice) => {
    if (!editing) return
    setBusyId(editing.id)
    setDialogError(null)
    try {
      const updated = await (choice === 'auto' ? api.resetRole(editing.id) : api.setRole(editing.id, choice))
      replace(updated)
      setEditing(null)
      toast(`${updated.name}: ${roleLabel(updated.role)}${updated.source ? ` (${SOURCE_LABEL[updated.source]})` : ''}`)
    } catch (e) {
      setDialogError(errorText(e))
    } finally {
      setBusyId(null)
    }
  }

  const filtered = Boolean(q || storeId !== null || role || source || active !== null)

  return (
    <>
      <h1>{cfg.title}</h1>
      <p className="muted admin-intro">
        {cfg.intro}
        {view === 'pending' && (
          <>
            {' '}
            <Link to="/admin/rules">ไปที่กฎอัตโนมัติ</Link>
          </>
        )}
      </p>

      <div className="filters" role="search">
        <label className="search-box filter-q">
          <span className="sr-only">ค้นหา</span>
          <SearchIcon size={18} />
          <input
            className="search"
            type="search"
            value={q}
            maxLength={100}
            onChange={(e) => setQ(e.target.value)}
            placeholder="ค้นหาชื่อ, username หรือรหัสพนักงาน"
          />
        </label>
        <label className="filter">
          <span>สาขา</span>
          <select value={storeId ?? ''} onChange={(e) => setStoreId(e.target.value || null)}>
            <option value="">ทุกสาขา</option>
            {stores.map((s) => (
              <option key={s.store} value={s.store}>
                {s.store_name}
                {s.active ? '' : ' (ปิดอยู่)'}
              </option>
            ))}
          </select>
        </label>
        {view === 'all' && (
          <label className="filter">
            <span>สิทธิ์</span>
            <select value={role ?? ''} onChange={(e) => setRole((e.target.value || null) as RoleFilter | null)}>
              <option value="">ทั้งหมด</option>
              <option value="user">user</option>
              <option value="dev">dev</option>
              <option value="admin">admin</option>
              <option value="none">ยังไม่มีสิทธิ์</option>
            </select>
          </label>
        )}
        {view !== 'pending' && (
          <label className="filter">
            <span>ได้มาจาก</span>
            <select value={source ?? ''} onChange={(e) => setSource((e.target.value || null) as RoleSource | null)}>
              <option value="">ทั้งหมด</option>
              <option value="auto">อัตโนมัติ (กฎแผนก)</option>
              <option value="manual">ตั้งเอง</option>
            </select>
          </label>
        )}
        <label className="filter">
          <span>สถานะ</span>
          <select
            value={active === null ? '' : String(active)}
            onChange={(e) => setActive(e.target.value === '' ? null : e.target.value === 'true')}
          >
            <option value="">ทั้งหมด</option>
            <option value="true">ใช้งานได้</option>
            <option value="false">ถูกบล็อก</option>
          </select>
        </label>
      </div>

      {error && (
        <div className="alert alert-error" role="alert">
          {error}{' '}
          <button type="button" className="linklike" onClick={load}>
            ลองใหม่
          </button>
        </div>
      )}
      {rows === null && !error && <p className="loading">กำลังโหลด…</p>}
      {rows !== null && rows.length === 0 && (
        <EmptyState
          title={filtered ? 'ไม่พบพนักงานตามเงื่อนไขนี้' : cfg.empty}
          hint={view === 'all' && !filtered ? 'พนักงานจะขึ้นในรายการนี้หลังจากเข้าสู่ระบบครั้งแรก' : undefined}
        />
      )}

      {rows !== null && rows.length > 0 && (
        <div className="table-wrap">
          <table className="table staff-table">
            <thead>
              <tr>
                <th>ชื่อ</th>
                <th>แผนก</th>
                <th>สาขา</th>
                <th>สิทธิ์</th>
                <th>เข้าระบบล่าสุด</th>
                <th>สถานะ</th>
                <th>
                  <span className="sr-only">จัดการ</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} className={r.active ? '' : 'blocked'}>
                  <td>
                    <div className="strong">{r.name}</div>
                    <div className="muted small mono">
                      {r.ad_domain}\{r.ad_username}
                      {r.employee_id ? ` · ${r.employee_id}` : ''}
                    </div>
                  </td>
                  <td>
                    {r.department ?? '-'}
                    {r.title && <div className="muted small">{r.title}</div>}
                  </td>
                  <td>
                    {r.store_id ? (
                      <>
                        {r.store_name}
                        {!r.store_active && <div className="muted small">สาขานี้ยังไม่เปิดใช้งาน</div>}
                      </>
                    ) : (
                      <>
                        <span className="muted">ไม่พบสาขา</span>
                        {(r.office || r.org_code) && (
                          <div className="muted small">
                            AD: {[r.office, r.org_code].filter(Boolean).join(' · ')}
                          </div>
                        )}
                      </>
                    )}
                  </td>
                  <td>
                    <span className={roleBadgeClass(r.role)}>{roleLabel(r.role)}</span>
                    {r.source && <div className="muted small">{SOURCE_LABEL[r.source]}</div>}
                  </td>
                  <td className="num">{formatDateTime(r.last_login_at)}</td>
                  <td>
                    {r.active ? (
                      <span className="badge badge-success">ใช้งานได้</span>
                    ) : (
                      <span className="badge badge-danger">ถูกบล็อก</span>
                    )}
                  </td>
                  <td>
                    {r.id === me.id ? (
                      <span className="muted small">คุณเอง</span>
                    ) : (
                      <div className="row-actions">
                        <button
                          type="button"
                          className="btn small primary"
                          disabled={busyId === r.id}
                          onClick={() => {
                            setDialogError(null)
                            setEditing(r)
                          }}
                        >
                          เปลี่ยนสิทธิ์
                        </button>
                        <button
                          type="button"
                          className={`btn small ${r.active ? 'outline' : 'secondary'}`}
                          disabled={busyId === r.id}
                          onClick={() => void toggleBlock(r)}
                        >
                          {r.active ? 'บล็อก' : 'ปลดบล็อก'}
                        </button>
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {next && rows !== null && (
        <div className="load-more">
          <button type="button" className="btn outline" onClick={loadMore} disabled={loadingMore}>
            {loadingMore ? 'กำลังโหลด…' : 'โหลดเพิ่ม'}
          </button>
        </div>
      )}

      {editing && (
        <RoleDialog
          row={editing}
          busy={busyId === editing.id}
          error={dialogError}
          onConfirm={(c) => void changeRole(c)}
          onCancel={() => setEditing(null)}
        />
      )}
    </>
  )
}
