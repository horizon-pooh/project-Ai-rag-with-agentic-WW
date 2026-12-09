import { useCallback, useEffect, useState } from 'react'
import { isApiError } from '../api/client'
import { api } from '../api/endpoints'
import type { DepartmentRow, RoleRule } from '../api/types'
import { SearchIcon } from '../components/Icons'
import { EmptyState } from '../components/Ui'
import { errorText, formatDateTime } from '../lib/format'
import { useDebounced } from '../lib/hooks'
import { useToast } from '../state/toast'

/** Admin: departments whose people get "user" automatically at login (role_rules, migration 0011). */
export default function RoleRulesPage() {
  const toast = useToast()
  const [rules, setRules] = useState<RoleRule[] | null>(null)
  const [rulesError, setRulesError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)

  const [q, setQ] = useState('')
  const debouncedQ = useDebounced(q, 300)
  const [depts, setDepts] = useState<DepartmentRow[] | null>(null)
  const [deptError, setDeptError] = useState<string | null>(null)

  const loadRules = useCallback(() => {
    setRulesError(null)
    api
      .roleRules()
      .then(setRules)
      .catch((e: unknown) => setRulesError(errorText(e)))
  }, [])
  useEffect(loadRules, [loadRules])

  const loadDepts = useCallback(() => {
    setDeptError(null)
    api
      .departments(debouncedQ)
      .then(setDepts)
      .catch((e: unknown) => setDeptError(errorText(e)))
  }, [debouncedQ])
  useEffect(loadDepts, [loadDepts])

  const run = async (key: string, fn: () => Promise<void>) => {
    setBusy(key)
    try {
      await fn()
    } catch (e) {
      toast(isApiError(e, 'conflict') ? (e.serverMessage ?? 'แผนกนี้มีกฎอยู่แล้ว') : errorText(e), 'error')
    } finally {
      setBusy(null)
    }
  }

  const add = (d: DepartmentRow) =>
    run(`add:${d.department}`, async () => {
      const ok = window.confirm(
        `เพิ่มกฎ: แผนก "${d.department}" ได้ user อัตโนมัติ?\n\nมีผลตอนแต่ละคนเข้าสู่ระบบครั้งถัดไป และต้องอยู่สาขาที่เปิดใช้งาน (ตอนนี้มี ${d.people} คนในแผนกนี้ที่เคยเข้าสู่ระบบ)`,
      )
      if (!ok) return
      const rule = await api.createRoleRule(d.department)
      setRules((rs) => [rule, ...(rs ?? [])])
      setDepts((ds) => (ds ?? []).map((x) => (x.department === d.department ? { ...x, has_rule: true, rule_active: true } : x)))
      toast(`เพิ่มกฎ "${d.department}" แล้ว`)
    })

  const toggle = (r: RoleRule) =>
    run(`rule:${r.id}`, async () => {
      if (
        r.active &&
        !window.confirm(
          `ปิดกฎ "${r.department}"?\n\nคนในแผนกนี้ที่ได้ user อัตโนมัติจะหมดสิทธิ์ตอนเข้าสู่ระบบครั้งถัดไป (คนที่ตั้งสิทธิ์เองไม่กระทบ)`,
        )
      )
        return
      const updated = await api.setRoleRuleActive(r.id, !r.active)
      setRules((rs) => (rs ?? []).map((x) => (x.id === r.id ? updated : x)))
      setDepts((ds) =>
        (ds ?? []).map((x) => (x.department === r.department ? { ...x, rule_active: updated.active } : x)),
      )
    })

  const remove = (r: RoleRule) =>
    run(`rule:${r.id}`, async () => {
      if (
        !window.confirm(
          `ลบกฎ "${r.department}"?\n\nคนในแผนกนี้ที่ได้ user อัตโนมัติจะหมดสิทธิ์ตอนเข้าสู่ระบบครั้งถัดไป (คนที่ตั้งสิทธิ์เองไม่กระทบ)`,
        )
      )
        return
      await api.deleteRoleRule(r.id)
      setRules((rs) => (rs ?? []).filter((x) => x.id !== r.id))
      setDepts((ds) =>
        (ds ?? []).map((x) => (x.department === r.department ? { ...x, has_rule: false, rule_active: null } : x)),
      )
    })

  return (
    <>
      <h1>กฎอัตโนมัติ</h1>
      <p className="muted admin-intro">
        คนในแผนกที่อยู่ในรายการนี้ได้สิทธิ์ <strong>user</strong> อัตโนมัติตอนเข้าสู่ระบบ ถ้าสาขาใน AD
        ของเขาเปิดใช้งานในระบบแล้ว · ชื่อแผนกเทียบแบบไม่สนรหัสสาขาท้ายชื่อ เช่น “Customer Service
        Section(RSP)” ตรงกับกฎ “Customer Service Section” · กฎให้ได้แค่ user ส่วน admin/dev ตั้งทีละคนในแท็บพนักงาน ·
        เปลี่ยนกฎแล้วมีผลตอนแต่ละคนเข้าสู่ระบบครั้งถัดไป
      </p>

      <h2 className="section-title">กฎที่มีอยู่</h2>
      {rulesError && (
        <div className="alert alert-error" role="alert">
          {rulesError}{' '}
          <button type="button" className="linklike" onClick={loadRules}>
            ลองใหม่
          </button>
        </div>
      )}
      {rules === null && !rulesError && <p className="loading">กำลังโหลด…</p>}
      {rules !== null && rules.length === 0 && (
        <EmptyState
          title="ยังไม่มีกฎ"
          hint="ตอนนี้ไม่มีใครได้ user อัตโนมัติ เลือกแผนกจากรายการด้านล่างเพื่อเพิ่มกฎ"
        />
      )}
      {rules !== null && rules.length > 0 && (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>แผนก</th>
                <th>ให้สิทธิ์</th>
                <th>สถานะ</th>
                <th>เพิ่มโดย</th>
                <th>แก้ไขล่าสุด</th>
                <th>
                  <span className="sr-only">จัดการ</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {rules.map((r) => (
                <tr key={r.id} className={r.active ? '' : 'blocked'}>
                  <td className="strong">{r.department}</td>
                  <td>
                    <span className="badge role-badge role-user">user</span>
                  </td>
                  <td>
                    {r.active ? (
                      <span className="badge badge-success">เปิดใช้</span>
                    ) : (
                      <span className="badge badge-closed">ปิดอยู่</span>
                    )}
                  </td>
                  <td>{r.created_by?.name ?? '-'}</td>
                  <td className="num">{formatDateTime(r.updated_at)}</td>
                  <td>
                    <div className="row-actions">
                      <button
                        type="button"
                        className={`btn small ${r.active ? 'outline' : 'secondary'}`}
                        disabled={busy === `rule:${r.id}`}
                        onClick={() => void toggle(r)}
                      >
                        {r.active ? 'ปิด' : 'เปิด'}
                      </button>
                      <button
                        type="button"
                        className="btn small ghost"
                        disabled={busy === `rule:${r.id}`}
                        onClick={() => void remove(r)}
                      >
                        ลบ
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <h2 className="section-title">เพิ่มกฎจากแผนกที่เคยมีคนเข้าสู่ระบบ</h2>
      <p className="muted small">
        รายชื่อแผนกมาจาก AD ของคนที่เคยเข้าสู่ระบบ (ไม่ต้องพิมพ์เอง) · แผนกที่ยังไม่ขึ้น ให้คนในแผนกนั้นลองเข้าสู่ระบบ 1 ครั้งก่อน
      </p>
      <div className="filters" role="search">
        <label className="search-box filter-q">
          <span className="sr-only">ค้นหาแผนก</span>
          <SearchIcon size={18} />
          <input
            className="search"
            type="search"
            value={q}
            maxLength={100}
            onChange={(e) => setQ(e.target.value)}
            placeholder="ค้นหาชื่อแผนก"
          />
        </label>
      </div>
      {deptError && (
        <div className="alert alert-error" role="alert">
          {deptError}{' '}
          <button type="button" className="linklike" onClick={loadDepts}>
            ลองใหม่
          </button>
        </div>
      )}
      {depts === null && !deptError && <p className="loading">กำลังโหลด…</p>}
      {depts !== null && depts.length === 0 && (
        <EmptyState title={q ? 'ไม่พบแผนกนี้' : 'ยังไม่มีใครเข้าสู่ระบบ'} />
      )}
      {depts !== null && depts.length > 0 && (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>แผนก (ไม่รวมรหัสสาขา)</th>
                <th className="num">คนที่เคยเข้าระบบ</th>
                <th className="num">มีสิทธิ์แล้ว</th>
                <th>
                  <span className="sr-only">จัดการ</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {depts.map((d) => (
                <tr key={d.department}>
                  <td>{d.department}</td>
                  <td className="num">{d.people}</td>
                  <td className="num">{d.with_role}</td>
                  <td>
                    {d.has_rule ? (
                      <span className="muted small">มีกฎแล้ว{d.rule_active === false ? ' (ปิดอยู่)' : ''}</span>
                    ) : (
                      <button
                        type="button"
                        className="btn small primary"
                        disabled={busy === `add:${d.department}`}
                        onClick={() => void add(d)}
                      >
                        เพิ่มกฎ
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  )
}
