import { useState } from 'react'
import { MONTHS, quarterCalc, shownTaxes, sortedYears, uid, yearCalc, type TaxLine } from '../calc'
import { money, parseAmount, pct, toInput } from '../format'
import { update, useData } from '../store'
import type { ExtraTax } from '../types'
import { AmountField, Card, Check, ConfirmButton, IconButton, Icons, Page, Segmented, Sheet, YearPicker, toast } from './common'

interface DraftTax {
  id: string
  name: string
  mode: ExtraTax['mode']
  rate: string
  from: number
  amounts: string[]
}

const num = (s: string) => (s.trim() ? parseAmount(s) : 0)
const bad = (v: number) => Number.isNaN(v) || v < 0
const QUARTERS = [0, 1, 2, 3]

/** All taxes of one year: rates, ЕСВ by quarter, and the user's own taxes. */
function TaxesEditor({ year, onClose, onDeleted }: { year: number; onClose: () => void; onDeleted: () => void }) {
  const data = useData()
  const y = data.years[year]
  const [en, setEn] = useState(pct(y.enRate))
  const [mil, setMil] = useState(pct(y.milRate))
  const [esv, setEsv] = useState(y.esv.map(toInput))
  const [extra, setExtra] = useState<DraftTax[]>(() =>
    y.extra.map((t) => ({ id: t.id, name: t.name, mode: t.mode, rate: pct(t.rate), from: t.from, amounts: t.amounts.map(toInput) })),
  )
  // a tax added during the current year most likely starts now, not in quarters already paid
  const now = new Date()
  const startQuarter = year === now.getFullYear() ? Math.floor(now.getMonth() / 3) : 0

  const setTax = (i: number, patch: Partial<DraftTax>) => setExtra((xs) => xs.map((x, k) => (k === i ? { ...x, ...patch } : x)))
  const values = [en, mil, ...esv, ...extra.flatMap((t) => (t.mode === 'percent' ? [t.rate] : t.amounts))].map(num)
  const invalid = values.some(bad)

  const save = () => {
    update((d) => {
      const t = d.years[year]
      t.enRate = num(en) / 100
      t.milRate = num(mil) / 100
      t.esv = esv.map(num)
      t.extra = extra.map((x) => ({
        id: x.id,
        name: x.name.trim() || 'Налог',
        mode: x.mode,
        rate: x.mode === 'percent' ? num(x.rate) / 100 : 0,
        from: x.mode === 'percent' ? x.from : 0,
        amounts: x.mode === 'fixed' ? x.amounts.map(num) : [0, 0, 0, 0],
      }))
      // paid marks: keep those of the remaining taxes, start new ones unpaid
      const keep = new Set(['en', 'esv', 'mil', ...t.extra.map((x) => x.id)])
      for (const id of Object.keys(t.paid)) if (!keep.has(id)) delete t.paid[id]
      for (const x of t.extra) t.paid[x.id] ??= [false, false, false, false]
    })
    onClose()
  }
  const remove = () => {
    update((d) => {
      delete d.years[year]
    })
    toast(`${year} год удалён`)
    onDeleted()
  }

  return (
    <Sheet title={`Налоги ${year}`} onClose={onClose} onSave={save} saveLabel="Сохранить" saveDisabled={invalid}>
      <div className="form-grid">
        <label>Единый налог<AmountField value={en} onChange={setEn} invalid={bad(num(en))} suffix="%" /></label>
        <label>Военный сбор<AmountField value={mil} onChange={setMil} invalid={bad(num(mil))} suffix="%" /></label>
      </div>
      <p className="label">ЕСВ за квартал, ₴</p>
      <div className="form-grid">
        {esv.map((v, q) => (
          <label key={q}>
            {q + 1} квартал
            <AmountField value={v} onChange={(s) => setEsv((xs) => xs.map((x, k) => (k === q ? s : x)))} invalid={bad(num(v))} suffix="₴" />
          </label>
        ))}
      </div>

      {extra.map((t, i) => (
        <div className="extra-tax" key={t.id}>
          <div className="extra-tax-head">
            <input className="note" placeholder="Название налога" value={t.name} onChange={(e) => setTax(i, { name: e.target.value })} aria-label="Название налога" />
            <IconButton label="Удалить налог" onClick={() => setExtra((xs) => xs.filter((_, k) => k !== i))}>{Icons.trash}</IconButton>
          </div>
          <Segmented
            options={[{ value: 'percent', label: '% от дохода' }, { value: 'fixed', label: '₴ за квартал' }]}
            value={t.mode}
            onChange={(mode) => setTax(i, { mode })}
          />
          {t.mode === 'percent' ? (
            <>
              <label className="field">Ставка<AmountField value={t.rate} onChange={(s) => setTax(i, { rate: s })} invalid={bad(num(t.rate))} suffix="%" /></label>
              <p className="label">Начиная с</p>
              <Segmented
                options={QUARTERS.map((q) => ({ value: String(q), label: `${q + 1} кв` }))}
                value={String(t.from)}
                onChange={(v) => setTax(i, { from: Number(v) })}
              />
            </>
          ) : (
            <div className="form-grid">
              {t.amounts.map((v, q) => (
                <label key={q}>
                  {q + 1} квартал
                  <AmountField value={v} onChange={(s) => setTax(i, { amounts: t.amounts.map((x, k) => (k === q ? s : x)) })} invalid={bad(num(v))} suffix="₴" />
                </label>
              ))}
            </div>
          )}
        </div>
      ))}
      <button
        type="button"
        className="btn ghost"
        onClick={() => setExtra((xs) => [...xs, { id: uid(), name: '', mode: 'percent', rate: '', from: startQuarter, amounts: ['', '', '', ''] }])}
      >
        + Добавить налог
      </button>

      <p className="muted small">
        Всё здесь — только для {year} года. Новый год берёт налоги и ставки из предыдущего, ЕСВ — по самому большому кварталу.
      </p>
      {sortedYears(data).length > 1 && (
        <ConfirmButton label={`Удалить ${year} год`} confirmLabel="Точно удалить? Нажми ещё раз" onConfirm={remove} />
      )}
    </Sheet>
  )
}

const rateText = (t: TaxLine) => (t.mode === 'percent' ? `${pct(t.rate)}%` : '')

/** Month name for "paid in", with the year when it differs from the quarter's. */
function monthOption(year: number, index: number) {
  const y = Math.floor(index / 12)
  return `${MONTHS[index % 12]}${y !== year ? ` ${y}` : ''}`
}

export function Taxes({ year, setYear }: { year: number; setYear: (y: number) => void }) {
  const data = useData()
  const [editing, setEditing] = useState(false)
  const y = data.years[year]
  const yc = yearCalc(y)
  const taxes = shownTaxes(y)
  const now = new Date()
  const nowIdx = now.getFullYear() * 4 + Math.floor(now.getMonth() / 3)

  const toggle = (id: string, q: number) =>
    update((d) => {
      const p = (d.years[year].paid[id] ??= [false, false, false, false])
      p[q] = !p[q]
    })
  const setPaidMonth = (q: number, offset: number) =>
    update((d) => {
      d.years[year].paidMonth[q] = offset
    })

  return (
    <Page title="Налоги" action={<button type="button" className="link" onClick={() => setEditing(true)}>Изменить</button>}>
      <YearPicker year={year} onChange={setYear} />
      {QUARTERS.map((q) => {
        const c = quarterCalc(y, q)
        const due = taxes.filter((t) => c.byTax[t.id] > 0.005)
        const paid = due.filter((t) => y.paid[t.id]?.[q])
        const idx = year * 4 + q
        const status =
          idx > nowIdx ? <span className="pill">впереди</span>
            : !due.length ? null
            : paid.length === due.length ? <span className="pill good">✓ оплачено</span>
            : idx === nowIdx ? <span className="pill">идёт</span>
            : <span className="pill bad">не оплачено</span>
        const lastMonth = year * 12 + q * 3 + 2
        return (
          <Card key={q} title={`${q + 1} квартал`} aside={status}>
            <div className="muted small quarter-income">Доход {money(c.income)} ₴</div>
            {taxes.filter((t) => t.mode !== 'percent' || q >= t.from).map((t) => {
              const isPaid = Boolean(y.paid[t.id]?.[q])
              return (
                <div className="row" key={t.id}>
                  <Check checked={isPaid} onChange={() => toggle(t.id, q)} label={`${t.name} оплачен`} />
                  <button type="button" className="row-edit" onClick={() => setEditing(true)} aria-label={`Изменить: ${t.name}`}>
                    <div className="row-main">
                      <div className="row-title">{t.name} {rateText(t)}</div>
                    </div>
                    <div className={`row-value ${isPaid ? 'paid' : ''}`}>{money(c.byTax[t.id])} ₴</div>
                  </button>
                </div>
              )
            })}
            <div className="kv strong total-line"><span>Итого</span><span>{money(c.total)} ₴</span></div>
            {paid.length > 0 && (
              <label className="paid-month muted small">
                Месяц оплаты
                <select value={y.paidMonth[q] ?? 1} onChange={(e) => setPaidMonth(q, Number(e.target.value))}>
                  {[0, 1, 2, 3].map((o) => (
                    <option key={o} value={o}>{monthOption(year, lastMonth + o)}</option>
                  ))}
                </select>
              </label>
            )}
          </Card>
        )
      })}
      <Card title={`Итого за ${year}`}>
        <div className="kv-list">
          {taxes.map((t) => (
            <div className="kv" key={t.id}><span>{t.name}</span><span>{money(yc.byTax[t.id])} ₴</span></div>
          ))}
          <div className="kv strong"><span>Всего налогов</span><span>{money(yc.total)} ₴</span></div>
        </div>
        <button type="button" className="btn" onClick={() => setEditing(true)}>Изменить ставки, ЕСВ, добавить налог</button>
        <p className="muted small">
          Галочка — налог оплачен; неоплаченное видно на главной. «Месяц оплаты» — когда деньги ушли со счетов:
          в «Остатках» налоги вычитаются из «Ушло» именно в этом месяце.
        </p>
      </Card>
      {editing && (
        <TaxesEditor
          year={year}
          onClose={() => setEditing(false)}
          onDeleted={() => {
            setEditing(false)
            const rest = sortedYears(data).filter((x) => x.year !== year)
            setYear(rest[rest.length - 1].year)
          }}
        />
      )}
    </Page>
  )
}
