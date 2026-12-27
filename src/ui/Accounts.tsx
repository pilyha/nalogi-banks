import { useState, type ReactNode } from 'react'
import { useLinkedIds } from '../banks/links'
import { accountUAH, accountsTotal, uid } from '../calc'
import { SYMBOL, money, parseAmount, toInput, whole, withCur } from '../format'
import { update, useData } from '../store'
import type { Account, AccountKind, Currency } from '../types'
import { BankCard, SignedOutCard } from './BankPanel'
import { MonoCard } from './MonoPanel'
import { AmountField, Card, ConfirmButton, IconButton, Icons, Page, Segmented, Sheet } from './common'
import { useRates } from './useRates'

const CURRENCIES: Currency[] = ['UAH', 'USD', 'EUR', 'PLN']
const KINDS: { value: AccountKind; label: string }[] = [
  { value: 'bank', label: 'Счёт' },
  { value: 'cash', label: 'Наличные' },
  { value: 'crypto', label: 'Крипта' },
]

function AccountEditor({ account, onClose }: { account: Account | null; onClose: () => void }) {
  const [name, setName] = useState(account?.name ?? '')
  const [currency, setCurrency] = useState<Currency>(account?.currency ?? 'UAH')
  const [kind, setKind] = useState<AccountKind>(account?.kind ?? 'bank')
  const [balance, setBalance] = useState(toInput(account?.balance ?? null))
  const value = balance.trim() ? parseAmount(balance) : 0
  const invalid = Number.isNaN(value) || !name.trim()

  const save = () => {
    update((d) => {
      const next: Account = { id: account?.id ?? uid(), name: name.trim(), currency, balance: value, ...(kind === 'bank' ? {} : { kind }) }
      const i = d.accounts.findIndex((a) => a.id === next.id)
      if (i >= 0) d.accounts[i] = next
      else d.accounts.push(next)
    })
    onClose()
  }
  const remove = () => {
    update((d) => {
      d.accounts = d.accounts.filter((a) => a.id !== account!.id)
    })
    onClose()
  }

  return (
    <Sheet title={account ? account.name : 'Новый счёт'} onClose={onClose} onSave={save} saveLabel="Сохранить" saveDisabled={invalid}>
      <p className="label">Что это</p>
      <Segmented options={KINDS} value={kind} onChange={setKind} />
      <label className="field">
        Название
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Например, Моно Black" />
      </label>
      <p className="label">Валюта{kind === 'crypto' ? ' (пока сумма в деньгах, а не в монетах)' : ''}</p>
      <Segmented options={CURRENCIES.map((c) => ({ value: c, label: `${SYMBOL[c]} ${c}` }))} value={currency} onChange={setCurrency} />
      <p className="label">Сумма {account ? '' : '(долг — с минусом, кнопка ±)'}</p>
      <AmountField value={balance} onChange={setBalance} allowNegative invalid={Number.isNaN(value)} suffix={SYMBOL[currency]} />
      {account && <ConfirmButton label="Удалить счёт" confirmLabel="Точно удалить? Нажми ещё раз" onConfirm={remove} />}
    </Sheet>
  )
}

export function Accounts({ head }: { head: ReactNode }) {
  const data = useData()
  const { refresh, loading } = useRates()
  const [editing, setEditing] = useState<Account | 'new' | null>(null)
  const total = accountsTotal(data.accounts, data.rates)
  const linkedIds = useLinkedIds()
  // linked accounts are listed once, in the bank's own card
  const manual = data.accounts.filter((a) => !linkedIds.has(a.id))
  const debts = manual.filter((a) => a.balance < 0)
  const ofKind = (kind: AccountKind) => manual.filter((a) => a.balance >= 0 && (a.kind ?? 'bank') === kind)
  const [plain, crypto, cash] = [ofKind('bank'), ofKind('crypto'), ofKind('cash')]
  const row = (a: Account) => (
    <button type="button" key={a.id} className="row tappable" onClick={() => setEditing(a)}>
      <span className="cur-badge">{SYMBOL[a.currency]}</span>
      <div className="row-main"><div className="row-title">{a.name}</div></div>
      <div className={`row-value ${a.balance < 0 ? 'neg' : ''}`}>
        {withCur(a.balance, a.currency)}
        {a.currency !== 'UAH' && a.balance !== 0 && <div className="row-sub">≈ {whole(accountUAH(a, data.rates))} ₴</div>}
      </div>
      {Icons.chevron}
    </button>
  )

  return (
    <Page title="Счета" action={<IconButton label="Добавить счёт" onClick={() => setEditing('new')}>{Icons.plus}</IconButton>}>
      {head}
      <Card aside={<IconButton label="Обновить курс" onClick={refresh}><span className={loading ? 'spin' : ''}>{Icons.refresh}</span></IconButton>} title="Итого">
        <div className="hero">{whole(total.uah)} ₴</div>
        <div className="muted">≈ ${money(total.usd)} · ≈ €{money(total.eur)}</div>
        {!data.rates && <p className="muted small">Нет курса — валютные счета пока не учитываются.</p>}
      </Card>
      <BankCard />
      <MonoCard />
      <SignedOutCard />
      {(data.accounts.length === 0 || plain.length > 0) && (
        <Card title={plain.length < data.accounts.length ? 'Остальные счета' : undefined}>
          {data.accounts.length === 0 && <p className="muted small">Счетов пока нет. Нажми +, чтобы добавить.</p>}
          {plain.map(row)}
        </Card>
      )}
      {crypto.length > 0 && <Card title="Крипта">{crypto.map(row)}</Card>}
      {cash.length > 0 && <Card title="Наличные">{cash.map(row)}</Card>}
      {debts.length > 0 && <Card title="Долги">{debts.map(row)}</Card>}
      <p className="muted small center">Валюта пересчитывается по курсу покупки Монобанка, итог в $ и € — по курсу продажи.</p>
      {editing && <AccountEditor account={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
    </Page>
  )
}
