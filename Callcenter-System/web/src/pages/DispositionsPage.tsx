import { useCallback, useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react'
import { isApiError } from '../api/client'
import { api } from '../api/endpoints'
import type { AdminDisposition, Disposition, DispositionPatch } from '../api/types'
import { EmptyState } from '../components/Ui'
import { refreshDispositions } from '../lib/dispositions'
import { errorText } from '../lib/format'
import { useToast } from '../state/toast'

const MAX_LABEL = 100
const IN_USE_HINT = 'มีตั๋วใช้ตัวเลือกนี้แล้ว ซ่อนแทนได้'
const LAST_ACTIVE = 'ต้องมีตัวเลือกที่ใช้งานอยู่อย่างน้อย 1 รายการ'
const DUPLICATE = 'มีตัวเลือกชื่อนี้อยู่แล้ว'

type Dir = 'up' | 'down'
type Focusable = HTMLButtonElement | HTMLInputElement

function toPublic(d: AdminDisposition): Disposition {
  return { key: d.key, label: d.label, needs_note: d.needs_note, active: d.active, sort_order: d.sort_order }
}

/** The server's Thai message first (duplicate label, last active option…), then ours for a bare 409. */
function changeError(e: unknown, conflictText: string): string {
  if (isApiError(e, 'conflict') && !e.serverMessage) return conflictText
  return errorText(e)
}

const q = (label: string) => `“${label}”`

/** Admin: the options staff pick from when closing a case. */
export default function DispositionsPage() {
  const toast = useToast()
  const [rows, setRows] = useState<AdminDisposition[] | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [status, setStatus] = useState('')
  const [busy, setBusy] = useState(false)
  const busyRef = useRef(false)

  const [editing, setEditing] = useState<{ key: string; value: string } | null>(null)
  const [editError, setEditError] = useState<string | null>(null)
  const [newLabel, setNewLabel] = useState('')
  const [newNeedsNote, setNewNeedsNote] = useState(false)
  const [addError, setAddError] = useState<string | null>(null)

  // Controls by id ("up:<key>", "edit:<key>", "add-label"…), and where focus goes after the next render.
  const controls = useRef(new Map<string, Focusable>())
  const pendingFocus = useRef<string[] | null>(null)
  const bind = (id: string) => (el: Focusable | null) => {
    if (el) controls.current.set(id, el)
    else controls.current.delete(id)
  }

  const load = useCallback(() => {
    setLoadError(null)
    api
      .adminDispositions()
      .then(setRows)
      .catch((e: unknown) => setLoadError(errorText(e)))
  }, [])
  useEffect(() => {
    load()
  }, [load])

  // Every change lands in `rows`: hand the list to the close dialog / chat headers of this tab.
  useEffect(() => {
    if (rows) refreshDispositions(rows.map(toPublic))
  }, [rows])

  // Put focus back after a change re-rendered the table (a moved row, a closed editor, a deleted row).
  useEffect(() => {
    const wanted = pendingFocus.current
    if (!wanted) return
    pendingFocus.current = null
    for (const id of wanted) {
      const el = controls.current.get(id)
      if (el && !el.disabled) {
        el.focus()
        return
      }
    }
  })

  const editInput = useRef<HTMLInputElement>(null)
  const editingKey = editing?.key ?? null
  useEffect(() => {
    if (editingKey) editInput.current?.select()
  }, [editingKey])

  /** One change at a time. Buttons stay enabled (disabling would drop keyboard focus); extra clicks are ignored. */
  const mutate = async (
    fn: () => Promise<void>,
    conflictText: string,
    onError: (msg: string) => void = setError,
  ): Promise<boolean> => {
    if (busyRef.current) return false
    busyRef.current = true
    setBusy(true)
    setError(null)
    setStatus('')
    try {
      await fn()
      return true
    } catch (e) {
      onError(changeError(e, conflictText))
      // someone else may have changed the list: show the current one
      if (isApiError(e, 'conflict') || isApiError(e, 'bad_request') || isApiError(e, 'not_found')) load()
      return false
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }

  const patchRow = (row: AdminDisposition, changes: DispositionPatch, done: string, conflictText: string, onError?: (msg: string) => void) =>
    mutate(
      async () => {
        const d = await api.updateDisposition(row.key, changes)
        setRows((rs) =>
          rs ? rs.map((r) => (r.key === d.key ? { ...r, label: d.label, needs_note: d.needs_note, active: d.active } : r)) : rs,
        )
        setStatus(done)
      },
      conflictText,
      onError,
    )

  const toggleNeedsNote = (row: AdminDisposition) =>
    void patchRow(
      row,
      { needs_note: !row.needs_note },
      row.needs_note ? `${q(row.label)} ไม่ต้องพิมพ์เหตุผลแล้ว` : `${q(row.label)} ต้องพิมพ์เหตุผลแล้ว`,
      'บันทึกไม่ได้ ลองใหม่',
    )

  const toggleActive = (row: AdminDisposition) =>
    void patchRow(
      row,
      { active: !row.active },
      row.active ? `ซ่อน ${q(row.label)} แล้ว ตั๋วเก่ายังแสดงชื่อนี้` : `แสดง ${q(row.label)} ในหน้าปิดเคสแล้ว`,
      LAST_ACTIVE,
    )

  // ---- rename ----
  const startEdit = (row: AdminDisposition) => {
    setEditError(null)
    setEditing({ key: row.key, value: row.label })
  }
  const cancelEdit = () => {
    if (editing) pendingFocus.current = [`edit:${editing.key}`]
    setEditing(null)
    setEditError(null)
  }
  const saveEdit = async (row: AdminDisposition) => {
    if (!editing) return
    const label = editing.value.trim()
    if (!label) {
      setEditError('ชื่อต้องไม่ว่าง')
      return
    }
    if (label === row.label) {
      cancelEdit()
      return
    }
    setEditError(null)
    const ok = await patchRow(row, { label }, `เปลี่ยนชื่อเป็น ${q(label)} แล้ว`, DUPLICATE, setEditError)
    if (ok) {
      pendingFocus.current = [`edit:${row.key}`]
      setEditing(null)
      toast(`เปลี่ยนชื่อเป็น ${q(label)} แล้ว`)
    }
  }
  const onEditKey = (e: KeyboardEvent<HTMLInputElement>, row: AdminDisposition) => {
    if (e.nativeEvent.isComposing) return
    if (e.key === 'Enter') {
      e.preventDefault()
      void saveEdit(row)
    } else if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      cancelEdit()
    }
  }

  // ---- order ----
  const move = (index: number, dir: Dir) => {
    if (!rows) return
    const to = dir === 'up' ? index - 1 : index + 1
    if (to < 0 || to >= rows.length) return
    const row = rows[index]
    const keys = rows.map((r) => r.key)
    keys[index] = keys[to]
    keys[to] = row.key
    void mutate(async () => {
      const items = await api.orderDispositions(keys)
      // stay on the same button; at the top/bottom it is disabled, so take the other one
      pendingFocus.current = [`${dir}:${row.key}`, `${dir === 'up' ? 'down' : 'up'}:${row.key}`]
      setRows(items)
      setStatus(`ย้าย ${q(row.label)} ไปลำดับที่ ${to + 1} แล้ว`)
    }, 'จัดลำดับไม่ได้ รายการเปลี่ยนไปแล้ว ลองใหม่')
  }

  // ---- delete ----
  const remove = (row: AdminDisposition, index: number) => {
    if (!rows) return
    if (row.used_count > 0) {
      setError(`ลบ ${q(row.label)} ไม่ได้: ${IN_USE_HINT}`)
      return
    }
    if (!window.confirm(`ลบตัวเลือก ${q(row.label)}? ลบแล้วกู้คืนไม่ได้`)) return
    const neighbour = rows[index + 1] ?? rows[index - 1] ?? null
    void mutate(async () => {
      await api.deleteDisposition(row.key)
      pendingFocus.current = neighbour ? [`edit:${neighbour.key}`] : ['add-label']
      setRows((rs) => (rs ? rs.filter((r) => r.key !== row.key) : rs))
      setStatus(`ลบ ${q(row.label)} แล้ว`)
      toast(`ลบ ${q(row.label)} แล้ว`)
    }, `ลบ ${q(row.label)} ไม่ได้: ${IN_USE_HINT} หรือเป็นตัวเลือกสุดท้ายที่ใช้งานอยู่`)
  }

  // ---- add ----
  const add = async (e: FormEvent) => {
    e.preventDefault()
    const label = newLabel.trim()
    if (!label) {
      setAddError('พิมพ์ชื่อตัวเลือกก่อน')
      pendingFocus.current = ['add-label']
      return
    }
    setAddError(null)
    const ok = await mutate(
      async () => {
        await api.createDisposition(label, newNeedsNote)
        setRows(await api.adminDispositions())
      },
      DUPLICATE,
      setAddError,
    )
    if (ok) {
      pendingFocus.current = ['add-label']
      setNewLabel('')
      setNewNeedsNote(false)
      setStatus(`เพิ่ม ${q(label)} แล้ว`)
      toast(`เพิ่ม ${q(label)} แล้ว`)
    } else {
      pendingFocus.current = ['add-label']
    }
  }

  const activeCount = rows?.filter((r) => r.active).length ?? 0

  return (
    <>
      <h1>ตัวเลือกปิดเคส</h1>
      <p className="muted admin-intro">
        ตัวเลือกที่พนักงานเลือกตอนกด "ปิดเคส" เรียงตามลำดับในตารางนี้ · ตัวเลือกที่ "ต้องพิมพ์เหตุผล"
        จะให้พนักงานพิมพ์เหตุผลก่อนปิดเคส · การเปลี่ยนชื่อมีผลกับตั๋วเก่าด้วย · ตัวเลือกที่มีตั๋วใช้แล้วลบไม่ได้
        ให้ซ่อนแทน (ตั๋วเก่ายังแสดงชื่อเดิม)
      </p>

      <p className="sr-only" role="status" aria-live="polite">
        {busy ? 'กำลังบันทึก…' : status}
      </p>

      {loadError && (
        <div className="alert alert-error" role="alert">
          {loadError}{' '}
          <button type="button" className="linklike" onClick={load}>
            ลองใหม่
          </button>
        </div>
      )}
      {error && (
        <div className="alert alert-error" role="alert">
          {error}
        </div>
      )}
      {rows === null && !loadError && <p className="loading">กำลังโหลด…</p>}
      {rows !== null && rows.length === 0 && (
        <EmptyState title="ยังไม่มีตัวเลือกปิดเคส" hint="เพิ่มอย่างน้อย 1 ตัวเลือก พนักงานจึงจะปิดเคสได้" />
      )}

      {rows !== null && rows.length > 0 && (
        <div className="table-wrap">
          <table className="table disp-table">
            <caption className="sr-only">ตัวเลือกปิดเคส {rows.length} รายการ ใช้งานอยู่ {activeCount} รายการ</caption>
            <thead>
              <tr>
                <th scope="col">ลำดับ</th>
                <th scope="col">ชื่อที่แสดง</th>
                <th scope="col">ต้องพิมพ์เหตุผล</th>
                <th scope="col">สถานะ</th>
                <th scope="col">ใช้ไปแล้ว</th>
                <th scope="col">
                  <span className="sr-only">จัดการ</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => {
                const isEditing = editing?.key === r.key
                const inUse = r.used_count > 0
                return (
                  <tr key={r.key} className={r.active ? '' : 'row-hidden'}>
                    <td>
                      <div className="order-cell">
                        <span className="order-num">{i + 1}</span>
                        <button
                          type="button"
                          ref={bind(`up:${r.key}`)}
                          className="btn small icon-btn move-btn"
                          disabled={i === 0}
                          aria-label={`เลื่อน ${r.label} ขึ้น`}
                          title="เลื่อนขึ้น"
                          onClick={() => move(i, 'up')}
                        >
                          <span aria-hidden="true">↑</span>
                        </button>
                        <button
                          type="button"
                          ref={bind(`down:${r.key}`)}
                          className="btn small icon-btn move-btn"
                          disabled={i === rows.length - 1}
                          aria-label={`เลื่อน ${r.label} ลง`}
                          title="เลื่อนลง"
                          onClick={() => move(i, 'down')}
                        >
                          <span aria-hidden="true">↓</span>
                        </button>
                      </div>
                    </td>
                    <td className="label-cell">
                      {isEditing ? (
                        <div className="rename">
                          <input
                            ref={editInput}
                            value={editing?.value ?? ''}
                            onChange={(e) => setEditing({ key: r.key, value: e.target.value })}
                            onKeyDown={(e) => onEditKey(e, r)}
                            maxLength={MAX_LABEL}
                            aria-label={`ชื่อใหม่ของ ${r.label}`}
                            aria-invalid={editError ? true : undefined}
                            aria-describedby={editError ? `rename-err-${r.key}` : undefined}
                          />
                          <button type="button" className="btn small primary" onClick={() => void saveEdit(r)}>
                            บันทึก
                          </button>
                          <button type="button" className="btn small secondary" onClick={cancelEdit}>
                            ยกเลิก
                          </button>
                          {editError && (
                            <p className="field-error" id={`rename-err-${r.key}`} role="alert">
                              {editError}
                            </p>
                          )}
                        </div>
                      ) : (
                        <span className="disp-label">{r.label}</span>
                      )}
                    </td>
                    <td>
                      <label className="check-cell">
                        <input
                          type="checkbox"
                          checked={r.needs_note}
                          onChange={() => toggleNeedsNote(r)}
                          aria-label={`ต้องพิมพ์เหตุผลเมื่อเลือก ${r.label}`}
                        />
                        <span aria-hidden="true">{r.needs_note ? 'ต้องพิมพ์' : 'ไม่ต้อง'}</span>
                      </label>
                    </td>
                    <td>
                      {r.active ? (
                        <span className="badge badge-success">ใช้งาน</span>
                      ) : (
                        <span className="badge badge-closed">ซ่อน</span>
                      )}
                    </td>
                    <td className="num">{r.used_count.toLocaleString('th-TH')} ตั๋ว</td>
                    <td>
                      <div className="row-actions">
                        {!isEditing && (
                          <button
                            type="button"
                            ref={bind(`edit:${r.key}`)}
                            className="btn small secondary"
                            aria-label={`แก้ชื่อ ${r.label}`}
                            onClick={() => startEdit(r)}
                          >
                            แก้ชื่อ
                          </button>
                        )}
                        <button
                          type="button"
                          className="btn small secondary"
                          aria-label={r.active ? `ซ่อน ${r.label}` : `แสดง ${r.label}`}
                          onClick={() => toggleActive(r)}
                        >
                          {r.active ? 'ซ่อน' : 'แสดง'}
                        </button>
                        <button
                          type="button"
                          className="btn small outline"
                          aria-label={`ลบ ${r.label}`}
                          aria-disabled={inUse ? true : undefined}
                          aria-describedby={inUse ? `in-use-${r.key}` : undefined}
                          title={inUse ? IN_USE_HINT : undefined}
                          onClick={() => remove(r, i)}
                        >
                          ลบ
                        </button>
                        {inUse && (
                          <span id={`in-use-${r.key}`} className="sr-only">
                            {IN_USE_HINT}
                          </span>
                        )}
                      </div>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}

      {rows !== null && (
        <form className="add-form" onSubmit={(e) => void add(e)} noValidate>
          <h2 className="add-title">เพิ่มตัวเลือก</h2>
          <div className="add-row">
            <div className="add-field">
              <label htmlFor="add-label">ชื่อที่แสดง</label>
              <input
                id="add-label"
                ref={bind('add-label')}
                value={newLabel}
                onChange={(e) => {
                  setNewLabel(e.target.value)
                  if (addError) setAddError(null)
                }}
                maxLength={MAX_LABEL}
                placeholder="เช่น นัดติดต่อกลับ"
                aria-invalid={addError ? true : undefined}
                aria-describedby={addError ? 'add-error' : undefined}
              />
            </div>
            <label className="check-inline">
              <input type="checkbox" checked={newNeedsNote} onChange={(e) => setNewNeedsNote(e.target.checked)} />
              ต้องพิมพ์เหตุผล
            </label>
            <button type="submit" className="btn primary" disabled={!newLabel.trim()}>
              เพิ่ม
            </button>
          </div>
          {addError && (
            <p className="field-error" id="add-error" role="alert">
              {addError}
            </p>
          )}
        </form>
      )}
    </>
  )
}
