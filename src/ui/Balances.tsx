import { useState, type ReactNode } from 'react'
import { MONTHS, MONTHS_GEN, accountsTotal, ensureYear, monthEndRows, type MonthEndRow } from '../calc'
import { parseAmount, signed, toInput, whole } from '../format'
import { update, useData } from '../store'
import { BalanceChart } from './BalanceChart'
import { AmountField, Card, ConfirmButton, Icons, Page, Sheet, YearPicker, toast } from './common'

/** Early in a month the balance being recorded is usually the previous month's. */
function recordTarget(now = new Date()) {
  if (now.getDate() > 10) return { year: now.getFullYear(), month: now.getMonth() }
  const d = new Date(now.getFullYear(), now.getMonth() - 1, 1)
  return { year: d.getFullYear(), month: d.getMonth() }
}

/** How «Ушло» was worked out for one month. */
function SpentBreakdown({ row }: { row: MonthEndRow }) {
  if (row.spent == null || row.change == null) return null
  const prev = row.balance - row.change
  return (
    <div className="kv-list">
      <div className="kv"><span>Остаток прошлого месяца</span><span>{whole(prev)} ₴</span></div>
      <div className="kv"><span>+ доход за месяц</span><span>{whole(row.income)} ₴</span></div>
      {row.taxes > 0 && <div className="kv"><span>− налоги, оплаченные в этом месяце</span><span>{whole(row.taxes)} ₴</span></div>}
      <div className="kv"><span>− остаток на конец месяца</span><span>{whole(row.balance)} ₴</span></div>
      <div className="kv strong"><span>Ушло ≈</span><span>{whole(row.spent)} ₴</span></div>
    </div>
  )
}

function BalanceEditor({ year, month, row, onClose }: { year: number; month: number; row?: MonthEndRow; onClose: () => void }) {
  const data = useData()
  const current = data.years[year].monthEnd[month]
  const [value, setValue] = useState(toInput(current))
  const v = value.trim() ? parseAmount(value) : null
  const save = () => {
    update((d) => {
      d.years[year].monthEnd[month] = v
    })
    onClose()
  }
  return (
    <Sheet title={`Конец ${MONTHS_GEN[month]} ${year}`} onClose={onClose} onSave={save} saveLabel="Сохранить" saveDisabled={v != null && Number.isNaN(v)}>
      <p className="label">Сколько денег осталось на конец месяца, ₴</p>
      <AmountField value={value} onChange={setValue} allowNegative invalid={v != null && Number.isNaN(v)} suffix="₴" />
      {row && <SpentBreakdown row={row} />}
      {current != null && (
        <ConfirmButton
          label="Стереть запись"
          confirmLabel="Точно стереть? Нажми ещё раз"
          onConfirm={() => {
            update((d) => {
              d.years[year].monthEnd[month] = null
            })
            onClose()
          }}
        />
      )}
    </Sheet>
  )
}

export function Balances({ head, year, setYear }: { head: ReactNode; year: number; setYear: (y: number) => void }) {
  const data = useData()
  const [editing, setEditing] = useState<number | null>(null)
  const total = Math.round(accountsTotal(data.accounts, data.rates).uah)
  const target = recordTarget()
  const all = monthEndRows(data)
  const rows = all.filter((r) => r.year === year)
  const byMonth = new Map(rows.map((r) => [r.month, r]))
  const existing = data.years[target.year]?.monthEnd[target.month]

  const record = () => {
    update((d) => {
      ensureYear(d, target.year)
      d.years[target.year].monthEnd[target.month] = total
    })
    setYear(target.year)
    toast(`Записано: конец ${MONTHS_GEN[target.month]} — ${whole(total)} ₴`)
  }

  return (
    <Page title="Счета">
      {head}
      <Card title="Сейчас на счетах">
        <div className="hero">{whole(total)} ₴</div>
        <button type="button" className={`btn ${existing != null ? '' : 'primary'}`} onClick={record} disabled={!data.accounts.length}>
          {existing != null ? 'Перезаписать' : 'Записать'} как остаток на конец {MONTHS_GEN[target.month]}
        </button>
        {existing != null && <p className="muted small">Сейчас записано {whole(existing)} ₴</p>}
      </Card>

      <YearPicker year={year} onChange={setYear} />
      <Card title={`Остаток по месяцам · ${year}`}>
        <BalanceChart rows={rows} />
      </Card>

      <Card>
        <div className="table-head"><span>Месяц</span><span>Остаток</span><span>Изменение</span><span>Ушло ≈</span></div>
        {MONTHS.map((name, m) => {
          const r = byMonth.get(m)
          return (
            <button type="button" key={m} className="row tappable table-row" onClick={() => setEditing(m)}>
              <span>{name}</span>
              <span className="num">{r ? whole(r.balance) : <span className="muted">—</span>}</span>
              <span className="num muted">{r?.change != null ? signed(Math.round(r.change)) : ''}</span>
              <span className="num">{r?.spent != null ? whole(r.spent) : ''}</span>
              {Icons.chevron}
            </button>
          )
        })}
        <p className="muted small">
          «Ушло» ≈ остаток прошлого месяца + доход − остаток этого месяца, без налогов: оплаченные налоги квартала
          вычитаются в месяце оплаты (по умолчанию — первый месяц после квартала, меняется в «Налогах»).
        </p>
      </Card>
      {editing != null && <BalanceEditor year={year} month={editing} row={byMonth.get(editing)} onClose={() => setEditing(null)} />}
    </Page>
  )
}
