import { useMemo, useState } from 'react'
import { useBanks } from '../banks/erste'
import { bankAccounts } from '../banks/links'
import { rowDate, useMono } from '../banks/mono'
import { MONTHS, MONTHS_GEN } from '../calc'
import { signed, whole } from '../format'
import {
  CATEGORIES, categoryName, categoryOf, correctCategory, isSkipped, missingAccounts, monthSpending, shiftMonth, spendOps, spentUAH,
  type CategoryId, type CategorySum, type SpendOp,
} from '../spending'
import { update, useData } from '../store'
import { SignedOutCard, amount, dayMonth, monthTitle } from './BankPanel'
import { Card, Check, ConfirmButton, Icons, Page, Sheet, toast } from './common'

const NO_ERSTE = { accounts: [], data: {} }
const NO_MONO = { saved: null, data: {} }

/** The banks this device is signed in to, as the spending view needs them. */
function useSources() {
  const b = useBanks()
  const m = useMono()
  const mono = useMemo(() => (b.settings ? { saved: m.saved, data: m.data } : NO_MONO), [b.settings, m.saved, m.data])
  const erste = useMemo(() => (b.settings && b.session ? { accounts: bankAccounts(b), data: b.data } : NO_ERSTE), [b.settings, b.session, b.data])
  return { mono, erste, monoLeft: b.settings && m.saved ? m.left : 0 }
}

function CategoryChips({ value, skipped, onPick }: { value: CategoryId; skipped: boolean; onPick: (id: CategoryId) => void }) {
  return (
    <div className="chips" role="radiogroup">
      {CATEGORIES.filter((c) => isSkipped(c.id) === skipped).map((c) => (
        <button key={c.id} type="button" role="radio" aria-checked={c.id === value} className={c.id === value ? 'on' : ''} onClick={() => onPick(c.id)}>
          {c.name}
        </button>
      ))}
    </div>
  )
}

function OpSheet({ op, ops, onClose }: { op: SpendOp; ops: SpendOp[]; onClose: () => void }) {
  const { spending: rules, rates } = useData()
  const current = categoryOf(op, rules)
  const byHand = !!rules?.ops[op.id]
  const byRule = !byHand && !!rules?.merchants[op.merchant]
  const [picked, setPicked] = useState<CategoryId>(current)
  // one shop is always the same thing; transfers and cash are not
  const [all, setAll] = useState(byRule || (!byHand && !['people', 'cash', 'own'].includes(op.auto)))
  const same = ops.filter((o) => o.merchant === op.merchant)

  const save = (id: CategoryId | null) => {
    update((d) => {
      d.spending = correctCategory(d.spending, op, id, all ? same : null)
    })
    toast(id ? `${all ? `Все «${op.title}»` : op.title}: ${categoryName(id)}` : 'Категория снова определяется сама')
    onClose()
  }

  return (
    <Sheet title={op.title} onClose={onClose} onSave={() => save(picked)} saveLabel="Сохранить" saveDisabled={picked === current && all === byRule}>
      <div className="hero">{amount(op.amount, op.currency, true)}</div>
      <p className="muted small">
        {dayMonth(op.date)}.{op.date.slice(0, 4)} · {op.account}
        {op.currency !== 'UAH' && ` · ≈ ${whole(Math.abs(spentUAH(op, rates)))} ₴`}
        {op.pending ? ' · не проведена' : ''}
      </p>
      {op.note && <p className="muted small">{op.note}</p>}

      <p className="label">Категория</p>
      <CategoryChips value={picked} skipped={false} onPick={setPicked} />
      <p className="label">Не считать в тратах</p>
      <CategoryChips value={picked} skipped onPick={setPicked} />

      <div className="row">
        <div className="row-main">
          <div className="row-title">Ко всем «{op.title}»</div>
          <div className="row-sub">{same.length > 1 ? `Сейчас таких операций: ${same.length}, и к новым тоже` : 'И к новым операциям тоже'}</div>
        </div>
        <Check checked={all} onChange={() => setAll(!all)} label={`Применить ко всем «${op.title}»`} />
      </div>
      {(byHand || byRule) && (
        <ConfirmButton
          label={byHand ? 'Убрать мою правку этой операции' : `Убрать моё правило для «${op.title}»`}
          confirmLabel="Категория будет определяться сама. Нажми ещё раз"
          onConfirm={() => save(null)}
        />
      )}
    </Sheet>
  )
}

function CategorySheet({ id, group, month, onOpen, onClose }: { id: CategoryId; group?: CategorySum; month: string; onOpen: (op: SpendOp) => void; onClose: () => void }) {
  const { rates } = useData()
  return (
    <Sheet title={categoryName(id)} onClose={onClose}>
      <div className="hero">{whole(group?.sum ?? 0)} ₴</div>
      <p className="muted small">{monthTitle(month)} · нажми на операцию, чтобы поменять категорию</p>
      {!group && <p className="muted small">Здесь больше нет операций.</p>}
      {group?.ops.map((op) => (
        <button type="button" key={op.id} className="row tappable" onClick={() => onOpen(op)}>
          <div className="row-main">
            <div className="row-title">{op.title}</div>
            <div className="row-sub">{dayMonth(op.date)} · {op.account}{op.pending ? ' · не проведена' : ''}{op.amount > 0 ? ' · возврат' : ''}</div>
          </div>
          <div className="row-value">
            {amount(op.amount, op.currency, true)}
            {op.currency !== 'UAH' && <div className="row-sub">≈ {whole(Math.abs(spentUAH(op, rates)))} ₴</div>}
          </div>
          {Icons.chevron}
        </button>
      ))}
    </Sheet>
  )
}

/** What the same days of the month before cost; nothing when its operations are not all here. */
function Comparison({ total, before, label }: { total: number; before: number; label: string }) {
  const diff = Math.round(total) - Math.round(before)
  return (
    <div className="kv-list">
      <div className="kv"><span>{label}</span><span>{whole(before)} ₴</span></div>
      <div className="kv"><span>Разница</span><span>{signed(diff)} ₴ · {signed(Math.round((diff / before) * 100))}%</span></div>
    </div>
  )
}

export function Spending({ openSettings }: { openSettings: () => void }) {
  const { rates, spending: rules } = useData()
  const { hosted } = useBanks()
  const { mono, erste, monoLeft } = useSources()
  const ops = useMemo(() => spendOps(mono, erste, rates), [mono, erste, rates])
  const today = rowDate({ id: '', amount: 0, time: Date.now() / 1000 })
  const thisMonth = today.slice(0, 7)
  const [month, setMonth] = useState(thisMonth)
  const [category, setCategory] = useState<CategoryId | null>(null)
  const [opened, setOpened] = useState<SpendOp | null>(null)

  const connected = !!mono.saved || erste.accounts.length > 0
  if (!connected) {
    return (
      <Page title="Траты">
        <SignedOutCard />
        <Card title="Траты по категориям">
          <p className="small">Когда банк подключён, здесь видно, на что ушли деньги за месяц: продукты, кафе, такси и так далее.</p>
          {!hosted && <p className="muted small">Для этого нужна своя копия приложения: как её создать, написано в настройках.</p>}
          <button type="button" className="btn primary" onClick={openSettings}>Подключить банк</button>
        </Card>
      </Page>
    )
  }

  const first = ops.length ? ops[ops.length - 1].date.slice(0, 7) : thisMonth
  const m = monthSpending(ops, rules, rates, month)
  const prev = shiftMonth(month, -1)
  const lastDay = month === thisMonth ? Number(today.slice(8)) : 31
  const before = monthSpending(ops, rules, rates, prev, lastDay)
  const missing = missingAccounts(mono, erste, month)
  const comparable = before.total > 0 && missingAccounts(mono, erste, prev).every((name) => missing.includes(name))
  const prevIndex = Number(prev.slice(5)) - 1
  const max = Math.max(1, ...m.counted.map((c) => c.sum))
  const group = [...m.counted, ...m.skipped].find((c) => c.id === category)

  return (
    <Page title="Траты">
      <Card>
        <div className="month-nav">
          <button type="button" className="icon-btn" aria-label="Предыдущий месяц" disabled={month <= first} onClick={() => setMonth(prev)}>‹</button>
          <h2>{monthTitle(month)}</h2>
          <button type="button" className="icon-btn" aria-label="Следующий месяц" disabled={month >= thisMonth} onClick={() => setMonth(shiftMonth(month, 1))}>›</button>
        </div>
        <div className="hero">{whole(m.total)} ₴</div>
        {comparable && (
          <Comparison
            total={m.total}
            before={before.total}
            label={lastDay === 31 ? MONTHS[prevIndex] : `${lastDay > 1 ? '1–' : ''}${lastDay} ${MONTHS_GEN[prevIndex]}`}
          />
        )}
        {!comparable && before.total > 0 && <p className="muted small">Сравнения нет: за {MONTHS[prevIndex].toLowerCase()} загружены не все операции.</p>}
        {monoLeft > 0 && <p className="muted small">Загружаю операции Mono: ещё около {monoLeft} мин, пока приложение открыто.</p>}
        {missing.length > 0 && <p className="muted small">За этот месяц есть не все операции: {missing.join(', ')}.</p>}
        {m.unpriced > 0 && <p className="muted small">Без курса валюты, поэтому не посчитано операций: {m.unpriced}.</p>}
      </Card>

      <Card title="На что ушло">
        {!m.counted.length && <p className="muted small">За этот месяц трат нет.</p>}
        {m.counted.map((c) => (
          <button type="button" key={c.id} className="row tappable share-row" onClick={() => setCategory(c.id)}>
            <div className="row-main">
              <div className="row-title">{categoryName(c.id)}</div>
              <div className="share" aria-hidden="true"><span style={{ width: `${Math.max(0, (c.sum / max) * 100)}%` }} /></div>
            </div>
            <div className="row-value">
              {whole(c.sum)} ₴
              <div className="row-sub">{m.total > 0 ? Math.round((c.sum / m.total) * 100) : 0}%</div>
            </div>
            {Icons.chevron}
          </button>
        ))}
      </Card>

      {m.skipped.length > 0 && (
        <Card title="Не считается">
          {m.skipped.map((c) => (
            <button type="button" key={c.id} className="row tappable" onClick={() => setCategory(c.id)}>
              <div className="row-main"><div className="row-title">{categoryName(c.id)}</div></div>
              <div className="row-value">{whole(c.sum)} ₴</div>
              {Icons.chevron}
            </button>
          ))}
        </Card>
      )}
      <p className="muted small center">Возвраты вычтены. Валюта пересчитана по сегодняшнему курсу покупки Монобанка.</p>

      {category && <CategorySheet id={category} group={group} month={month} onOpen={setOpened} onClose={() => setCategory(null)} />}
      {opened && <OpSheet op={opened} ops={ops} onClose={() => setOpened(null)} />}
    </Page>
  )
}
