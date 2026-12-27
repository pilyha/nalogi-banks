import { useLayoutEffect, useRef, useState } from 'react'
import { MONTHS } from '../calc'
import type { MonthEndRow } from '../calc'
import { signed, whole } from '../format'

const SHORT = ['янв', 'фев', 'мар', 'апр', 'май', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек']

function niceStep(max: number) {
  const raw = max / 3
  const mag = 10 ** Math.floor(Math.log10(raw || 1))
  return [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? raw
}

const compact = (n: number) =>
  Math.abs(n) >= 1e6 ? `${Math.round(n / 1e5) / 10} млн` : Math.abs(n) >= 1000 ? `${Math.round(n / 1000)}k` : String(n)

/** Column chart of month-end balances; tap a column to read its values. */
export function BalanceChart({ rows }: { rows: MonthEndRow[] }) {
  const box = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(320)
  const [sel, setSel] = useState<number | null>(null)
  useLayoutEffect(() => {
    const el = box.current
    if (!el) return
    const ro = new ResizeObserver(([e]) => setWidth(Math.max(200, e.contentRect.width)))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  if (!rows.length) return <p className="muted small">Пока нет записанных остатков.</p>

  const active = sel != null && sel < rows.length ? sel : rows.length - 1
  const H = 150
  const top = 10
  const bottom = 20
  const axis = 34
  const max = Math.max(0, ...rows.map((r) => r.balance))
  const min = Math.min(0, ...rows.map((r) => r.balance))
  const step = niceStep(Math.max(max - min, 1))
  const hi = Math.ceil(max / step) * step || step
  const lo = Math.floor(min / step) * step
  const y = (v: number) => top + ((hi - v) / (hi - lo)) * (H - top - bottom)
  const band = (width - axis) / rows.length
  const barW = Math.max(4, Math.min(24, band - 6))
  const ticks: number[] = []
  for (let v = lo; v <= hi + 1e-9; v += step) ticks.push(v)
  const showEvery = band < 22 ? Math.ceil(22 / band) : 1

  const r = rows[active]
  return (
    <div className="chart" ref={box}>
      <div className="chart-readout" aria-live="polite">
        <span className="muted">{MONTHS[r.month]} {r.year}</span>
        <strong>{whole(r.balance)} ₴</strong>
        {r.change != null && <span className="muted">{signed(r.change)} к прошлому</span>}
        {r.spent != null && <span className="muted">ушло ≈ {whole(r.spent)} ₴</span>}
      </div>
      <svg width={width} height={H} role="img" aria-label="Остаток на конец месяца">
        {ticks.map((t) => (
          <g key={t}>
            <line x1={axis} x2={width} y1={y(t)} y2={y(t)} className={t === 0 ? 'baseline' : 'grid'} />
            <text x={axis - 6} y={y(t) + 3.5} textAnchor="end" className="tick">{compact(t)}</text>
          </g>
        ))}
        {rows.map((row, i) => {
          const cx = axis + band * i + band / 2
          const y0 = y(0)
          const y1 = y(row.balance)
          const h = Math.abs(y0 - y1)
          const rad = Math.min(4, h, barW / 2)
          const x = cx - barW / 2
          // rounded at the data end, square at the baseline
          const d = row.balance >= 0
            ? `M${x},${y0} V${y1 + rad} Q${x},${y1} ${x + rad},${y1} H${x + barW - rad} Q${x + barW},${y1} ${x + barW},${y1 + rad} V${y0} Z`
            : `M${x},${y0} V${y1 - rad} Q${x},${y1} ${x + rad},${y1} H${x + barW - rad} Q${x + barW},${y1} ${x + barW},${y1 - rad} V${y0} Z`
          return (
            <g key={`${row.year}-${row.month}`} onClick={() => setSel(i)} className="bar-hit">
              <rect x={axis + band * i} y={0} width={band} height={H} fill="transparent" />
              <path d={d} className={`bar ${i === active ? 'on' : ''}`} />
              {(i % showEvery === 0 || i === active) && (
                <text x={cx} y={H - 5} textAnchor="middle" className={`tick ${i === active ? 'strong' : ''}`}>
                  {row.month === 0 ? `’${String(row.year).slice(2)}` : SHORT[row.month]}
                </text>
              )}
            </g>
          )
        })}
      </svg>
    </div>
  )
}
