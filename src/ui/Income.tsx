import { useState } from 'react'
import { MONTHS, monthIncome, quarterCalc, shownTaxes, uid, yearCalc } from '../calc'
import { money, parseAmount, pct, toInput, whole } from '../format'
import { update, useData } from '../store'
import { AmountField, Card, IconButton, Icons, Page, Sheet, YearPicker } from './common'

interface DraftEntry {
  id: string
  amount: string
  note: string
}

function MonthEditor({ year, month, onClose }: { year: number; month: number; onClose: () => void }) {
  const data = useData()
  const y = data.years[year]
  const m = y.months[month]
  const [entries, setEntries] = useState<DraftEntry[]>(() =>
    m.entries.length
      ? m.entries.map((e) => ({ id: e.id, amount: toInput(e.amount), note: e.note ?? '' }))
      : [{ id: uid(), amount: '', note: '' }],
  )
  const [usd, setUsd] = useState(toInput(m.usd))

  const parsed = entries.map((e) => (e.amount.trim() ? parseAmount(e.amount) : null))
  const usdVal = usd.trim() ? parseAmount(usd) : null
  const invalid = parsed.some((p) => p != null && Number.isNaN(p)) || (usdVal != null && Number.isNaN(usdVal))
  const total = parsed.reduce<number>((a, p) => a + (p && !Number.isNaN(p) ? p : 0), 0)

  const setEntry = (i: number, patch: Partial<DraftEntry>) =>
    setEntries((xs) => xs.map((x, k) => (k === i ? { ...x, ...patch } : x)))

  const save = () => {
    update((d) => {
      d.years[year].months[month] = {
        entries: entries
          .map((e, i) => ({ id: e.id, amount: parsed[i], note: e.note.trim() }))
          .filter((e): e is { id: string; amount: number; note: string } => e.amount != null && e.amount !== 0)
          .map((e) => (e.note ? e : { id: e.id, amount: e.amount })),
        usd: usdVal,
      }
    })
    onClose()
  }

  return (
    <Sheet title={`${MONTHS[month]} ${year}`} onClose={onClose} onSave={save} saveLabel="Сохранить" saveDisabled={invalid}>
      <p className="label">Поступления, ₴</p>
      {entries.map((e, i) => (
        <div className="entry" key={e.id}>
          <AmountField value={e.amount} onChange={(s) => setEntry(i, { amount: s })} invalid={parsed[i] != null && Number.isNaN(parsed[i]!)} suffix="₴" />
          <input className="note" placeholder="Комментарий" value={e.note} onChange={(ev) => setEntry(i, { note: ev.target.value })} />
          <IconButton label="Удалить поступление" onClick={() => setEntries((xs) => xs.filter((_, k) => k !== i))}>{Icons.trash}</IconButton>
        </div>
      ))}
      <button type="button" className="btn ghost" onClick={() => setEntries((xs) => [...xs, { id: uid(), amount: '', note: '' }])}>
        + Ещё поступление
      </button>

      <p className="label">В долларах (необязательно)</p>
      <AmountField value={usd} onChange={setUsd} invalid={usdVal != null && Number.isNaN(usdVal)} suffix="$" />

      <div className="kv-list">
        <div className="kv strong"><span>Итого за месяц</span><span>{money(total)} ₴</span></div>
        {shownTaxes(y).filter((t) => t.mode === 'percent' && Math.floor(month / 3) >= t.from).map((t) => (
          <div className="kv" key={t.id}><span>{t.name} {pct(t.rate)}%</span><span>{money(total * t.rate)} ₴</span></div>
        ))}
      </div>
    </Sheet>
  )
}

export function Income({ year, setYear }: { year: number; setYear: (y: number) => void }) {
  const data = useData()
  const [editing, setEditing] = useState<number | null>(null)
  const y = data.years[year]
  const yc = yearCalc(y)
  const now = new Date()

  const addNow = () => setEditing(year === now.getFullYear() ? now.getMonth() : 0)

  return (
    <Page title="Доходы" action={<IconButton label="Добавить поступление" onClick={addNow}>{Icons.plus}</IconButton>}>
      <YearPicker year={year} onChange={setYear} />
      <Card>
        <div className="muted small">Доход за {year}</div>
        <div className="hero">{money(yc.income)} ₴</div>
        <div className="muted">{yc.usd ? `$${whole(yc.usd)} · ` : ''}налоги {money(yc.total)} ₴</div>
      </Card>

      {[0, 1, 2, 3].map((q) => {
        const qc = quarterCalc(y, q)
        return (
          <Card key={q} title={`${q + 1} квартал`} aside={<span className="muted small">{money(qc.income)} ₴</span>}>
            {[0, 1, 2].map((k) => {
              const mi = q * 3 + k
              const m = y.months[mi]
              const inc = monthIncome(m)
              return (
                <button type="button" key={mi} className="row tappable" onClick={() => setEditing(mi)}>
                  <div className="row-main">
                    <div className="row-title">{MONTHS[mi]}</div>
                    {m.entries.length > 1 && <div className="row-sub">{m.entries.length} поступления</div>}
                  </div>
                  <div className="row-value">
                    {inc ? `${money(inc)} ₴` : <span className="muted">—</span>}
                    {m.usd ? <div className="row-sub">${whole(m.usd)}</div> : null}
                  </div>
                  {Icons.chevron}
                </button>
              )
            })}
          </Card>
        )
      })}
      {editing != null && <MonthEditor year={year} month={editing} onClose={() => setEditing(null)} />}
    </Page>
  )
}
