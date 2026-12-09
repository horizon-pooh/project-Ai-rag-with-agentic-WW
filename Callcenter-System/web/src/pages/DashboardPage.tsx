import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { api } from '../api/endpoints'
import type { DashboardPeriod, DurationStat, ServiceDashboard, StoreRef } from '../api/types'
import { errorText } from '../lib/format'

/**
 * Admin: service dashboard (DESIGN §8 "สูตร Dashboard งานบริการ", approved 2026-11-13).
 * Simple on purpose (owner's request 2026-11-13): a few big numbers in plain words and two
 * charts. Times show the median only ("โดยทั่วไป"); P90 and n sit in the tooltip.
 * Totals for everyone together: no per-staff numbers and no customer data. Reloads every 60 s.
 */

const REFRESH_MS = 60_000

const PERIODS: { key: DashboardPeriod; label: string }[] = [
  { key: 'today', label: 'วันนี้' },
  { key: '7d', label: '7 วัน' },
  { key: '30d', label: '30 วัน' },
]

const nf = new Intl.NumberFormat('th-TH')
const num = (n: number) => nf.format(n)
const hh = (h: number) => String(h).padStart(2, '0')

/** 45 วินาที · 12 นาที · 1 ชม. 20 นาที · 2 วัน 3 ชม. */
function formatDuration(s: number | null): string {
  if (s === null) return '–'
  if (s < 60) return `${Math.max(0, Math.round(s))} วินาที`
  const m = Math.round(s / 60)
  if (m < 60) return `${m} นาที`
  const h = Math.floor(m / 60)
  if (h < 24) return m % 60 ? `${h} ชม. ${m % 60} นาที` : `${h} ชม.`
  const d = Math.floor(h / 24)
  return h % 24 ? `${d} วัน ${h % 24} ชม.` : `${d} วัน`
}

function dayLabel(iso: string): string {
  return new Date(iso).toLocaleDateString('th-TH', { day: 'numeric', month: 'short', timeZone: 'Asia/Bangkok' })
}

export default function DashboardPage() {
  const [period, setPeriod] = useState<DashboardPeriod>('today')
  const [storeId, setStoreId] = useState<string | null>(null)
  const [stores, setStores] = useState<StoreRef[]>([])
  const [data, setData] = useState<ServiceDashboard | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [loadedAt, setLoadedAt] = useState<Date | null>(null)
  const seq = useRef(0)

  useEffect(() => {
    api
      .stores()
      .then(setStores)
      .catch(() => setStores([])) // the filter just shows "ทุกสาขา"
  }, [])

  const load = useCallback(() => {
    const mine = ++seq.current
    setLoading(true)
    api
      .serviceDashboard(period, storeId)
      .then((d) => {
        if (mine !== seq.current) return // a newer filter answered first
        setData(d)
        setError(null)
        setLoadedAt(new Date())
      })
      .catch((e: unknown) => {
        if (mine === seq.current) setError(errorText(e))
      })
      .finally(() => {
        if (mine === seq.current) setLoading(false)
      })
  }, [period, storeId])

  useEffect(() => {
    load()
    const t = window.setInterval(load, REFRESH_MS)
    return () => window.clearInterval(t)
  }, [load])

  // Filters changed: drop the old numbers instead of showing them under the new labels.
  useEffect(() => {
    setData(null)
  }, [period, storeId])

  return (
    <>
      <div className="dash-head">
        <h1>Dashboard</h1>
        <div className="dash-controls">
          <div className="dash-seg" role="group" aria-label="ช่วงเวลา">
            {PERIODS.map((p) => (
              <button
                key={p.key}
                type="button"
                aria-pressed={period === p.key}
                className={period === p.key ? 'on' : ''}
                onClick={() => setPeriod(p.key)}
              >
                {p.label}
              </button>
            ))}
          </div>
          <select
            aria-label="สาขา"
            value={storeId ?? ''}
            onChange={(e) => setStoreId(e.target.value || null)}
          >
            <option value="">ทุกสาขา</option>
            {stores.map((s) => (
              <option key={s.store} value={s.store}>
                {s.store_name}
                {s.active ? '' : ' (ปิดอยู่)'}
              </option>
            ))}
          </select>
          <button type="button" className="btn ghost" onClick={load} disabled={loading}>
            {loading ? 'กำลังโหลด…' : 'โหลดใหม่'}
          </button>
        </div>
      </div>
      {loadedAt && (
        <p className="muted dash-updated">
          อัปเดต {loadedAt.toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' })} · โหลดใหม่เองทุก 1 นาที
        </p>
      )}

      {error && (
        <div className="alert alert-error" role="alert">
          {error}{' '}
          <button type="button" className="linklike" onClick={load}>
            ลองใหม่
          </button>
        </div>
      )}
      {data === null && !error && <p className="loading">กำลังโหลด…</p>}
      {data && <Body d={data} />}
    </>
  )
}

function Body({ d }: { d: ServiceDashboard }) {
  const { live, tickets, closed } = d
  const periodName = PERIODS.find((p) => p.key === d.period)?.label ?? ''
  const from = dayLabel(d.since)
  const to = dayLabel(d.until)

  // Every closed case in one list: the staff's close options, then the two ways it closes by itself.
  const results = [
    ...closed.dispositions.map((x) => ({ key: x.key, label: x.label, count: x.count })),
    { key: '_resumed', label: 'ลูกค้ากลับไปคุยกับ AI', count: closed.by_reason.user_resumed },
    { key: '_timeout', label: 'ระบบปิดเอง (เงียบนานเกินกำหนด)', count: closed.by_reason.timeout },
  ].filter((r) => r.count > 0)

  // Cases per hour of the day, all days of the period added up.
  const perHour = Array.from({ length: 24 }, (_, h) => d.by_hour.reduce((sum, day) => sum + (day[h] ?? 0), 0))

  return (
    <>
      <h2 className="section-title">ตอนนี้</h2>
      <div className="dash-tiles">
        <Tile
          label="ลูกค้ารอเจ้าหน้าที่"
          value={num(live.waiting)}
          sub={live.waiting > 0 ? `รอนานสุด ${formatDuration(live.oldest_wait_s)}` : 'ไม่มีลูกค้ารอ'}
        />
        <Tile label="กำลังคุยกับเจ้าหน้าที่" value={num(live.assigned)} />
        <Tile
          label="รอนานเกินกำหนด"
          value={num(live.overdue)}
          warn={live.overdue > 0}
          sub={live.overdue > 0 ? 'ควรมีคนรับเคสด่วน' : 'ไม่มี'}
        />
      </div>

      <h2 className="section-title">
        {periodName} <span className="muted dash-range">{from === to ? from : `${from} – ${to}`}</span>
      </h2>
      <div className="dash-tiles">
        <Tile label="ลูกค้าขอคุยกับเจ้าหน้าที่" value={num(tickets.total)} unit="เคส" />
        <Tile label="ปิดเคสแล้ว" value={num(closed.total)} unit="เคส" />
        <TimeTile label="รอเจ้าหน้าที่รับเคส" stat={d.wait} />
        <TimeTile label="ได้คำตอบแรกภายใน" stat={d.first_reply} />
      </div>

      <div className="dash-grid">
        <Panel title="ผลการปิดเคส">
          {results.length === 0 ? (
            <p className="muted dash-empty">ยังไม่มีเคสที่ปิดในช่วงนี้</p>
          ) : (
            <Bars rows={results} total={closed.total} />
          )}
        </Panel>
        <Panel title="ช่วงเวลาที่ลูกค้าขอคุยมาก">
          <HourChart counts={perHour} />
        </Panel>
      </div>
    </>
  )
}

function Tile({
  label,
  value,
  unit,
  sub,
  warn,
  title,
}: {
  label: string
  value: string
  unit?: string
  sub?: ReactNode
  warn?: boolean
  title?: string
}) {
  return (
    <div className={`dash-tile${warn ? ' dash-tile-warn' : ''}`} title={title}>
      <div className="dash-tile-label">
        {warn && (
          <span className="dash-warn-icon" aria-hidden="true">
            !
          </span>
        )}
        {label}
      </div>
      <div className="dash-tile-value">
        {value}
        {unit && <span className="dash-unit"> {unit}</span>}
      </div>
      {sub && <div className="dash-tile-sub">{sub}</div>}
    </div>
  )
}

/** Median only ("โดยทั่วไป"); the slow tail and the count are in the tooltip. */
function TimeTile({ label, stat }: { label: string; stat: DurationStat }) {
  return (
    <Tile
      label={label}
      value={formatDuration(stat.p50_s)}
      sub={stat.n > 0 ? 'โดยทั่วไป (ไม่นับเคสนอกเวลาทำการ)' : 'ยังไม่มีข้อมูล'}
      title={
        stat.n > 0
          ? `ครึ่งหนึ่งของเคสเร็วกว่า ${formatDuration(stat.p50_s)} · 9 ใน 10 เคสเร็วกว่า ${formatDuration(stat.p90_s)} · จาก ${num(stat.n)} เคส`
          : undefined
      }
    />
  )
}

function Panel({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="dash-panel">
      <h3 className="dash-panel-title">{title}</h3>
      {children}
    </section>
  )
}

/** Horizontal bars, one hue: the row label carries identity, the bar only length. */
function Bars({ rows, total }: { rows: { key: string; label: string; count: number }[]; total: number }) {
  const max = Math.max(1, ...rows.map((r) => r.count))
  return (
    <ul className="dash-bars">
      {rows.map((r) => {
        const share = total > 0 ? Math.round((r.count / total) * 100) : 0
        return (
          <li key={r.key} title={`${r.label}: ${num(r.count)} เคส (${share}%)`}>
            <span className="dash-bar-label">{r.label}</span>
            <span className="dash-bar-track" aria-hidden="true">
              <span className="dash-bar" style={{ width: `${(r.count / max) * 100}%` }} />
            </span>
            <span className="dash-bar-value">{num(r.count)}</span>
          </li>
        )
      })}
    </ul>
  )
}

/** 24 columns, one per hour (Thai time); the busiest hour is named in words above the chart. */
function HourChart({ counts }: { counts: number[] }) {
  const max = Math.max(0, ...counts)
  const [hover, setHover] = useState<number | null>(null)
  if (max === 0) return <p className="muted dash-empty">ยังไม่มีเคสในช่วงนี้</p>

  const busiest = counts.indexOf(max)
  const shown = hover ?? busiest
  const caption =
    hover === null
      ? `ทักมากสุดช่วง ${hh(busiest)}:00–${hh(busiest + 1)}:00 (${num(max)} เคส)`
      : `${hh(hover)}:00–${hh(hover + 1)}:00 · ${num(counts[hover])} เคส`

  return (
    <div>
      <p className="dash-hour-caption">{caption}</p>
      <div className="dash-hours" onMouseLeave={() => setHover(null)} role="list" aria-label="จำนวนเคสตามชั่วโมง">
        {counts.map((n, h) => (
          <div
            key={h}
            role="listitem"
            className={`dash-hour${h === shown ? ' on' : ''}`}
            title={`${hh(h)}:00–${hh(h + 1)}:00 · ${num(n)} เคส`}
            aria-label={`${hh(h)}:00 ${num(n)} เคส`}
            onMouseEnter={() => setHover(h)}
          >
            <span className="dash-hour-bar" style={{ height: `${(n / max) * 100}%` }} />
          </div>
        ))}
      </div>
      <div className="dash-hour-axis" aria-hidden="true">
        {[0, 6, 12, 18].map((h) => (
          <span key={h}>{hh(h)}:00</span>
        ))}
        <span>24:00</span>
      </div>
    </div>
  )
}
