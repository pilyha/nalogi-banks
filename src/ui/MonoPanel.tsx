import { useMemo, useState } from 'react'
import { useBanks } from '../banks/erste'
import { useLinks } from '../banks/links'
import { connectMono, disconnectMono, monoItems, refreshMono, rowDate, useMono, type MonoItem } from '../banks/mono'
import { dateTime } from '../format'
import { useData } from '../store'
import { KeyChange, MonoKeyForm, type BankKeys } from './BankKeys'
import { LinkSection, amount, dayMonth, monthTitle } from './BankPanel'
import { Card, ConfirmButton, IconButton, Icons, Sheet } from './common'

/** The Monobank part of «Банки» in settings. */
export function MonoConnect({ keys, reload }: { keys: BankKeys | null; reload: () => void }) {
  const m = useMono()
  return (
    <>
      <p className="label">Mono</p>
      {keys && !keys.mono ? (
        <MonoKeyForm onDone={reload} />
      ) : m.saved ? (
        <ConfirmButton label="Отключить Mono на этом устройстве" confirmLabel="Отключить? Операции удалятся с устройства. Нажми ещё раз" onConfirm={disconnectMono} />
      ) : (
        <button type="button" className="btn primary" disabled={m.busy} onClick={() => connectMono()}>
          {m.busy ? 'Подключаю…' : 'Подключить Mono'}
        </button>
      )}
      {m.error && !(keys && !keys.mono) && <p className="bad small">{m.error}</p>}
      {keys?.mono && (
        <KeyChange bank="mono" name="токен Mono" from={keys.mono} reload={reload}>
          <MonoKeyForm onDone={reload} />
        </KeyChange>
      )}
    </>
  )
}

function MonoSheet({ item, onClose }: { item: MonoItem; onClose: () => void }) {
  const data = useMono().data[item.id]
  const rows = useMemo(() => (data?.rows ?? []).map((r) => ({ ...r, date: rowDate(r) })), [data])
  const months = useMemo(() => [...new Set(rows.map((r) => r.date.slice(0, 7)))].sort().reverse(), [rows])
  const [chosen, setMonth] = useState<string | null>(null)
  const month = chosen ?? months[0] ?? rowDate({ id: '', amount: 0, time: Date.now() / 1000 }).slice(0, 7)
  const i = months.indexOf(month)
  const shown = rows.filter((r) => r.date.startsWith(month))
  const total = (sign: 1 | -1) => shown.reduce((s, r) => s + (r.amount * sign > 0 ? Math.abs(r.amount) : 0), 0) / 100

  return (
    <Sheet title={item.label} onClose={onClose}>
      <LinkSection account={item} />
      <div className="btn-row">
        <button type="button" className="btn ghost" aria-label="Предыдущий месяц" disabled={i < 0 || i >= months.length - 1} onClick={() => setMonth(months[i + 1])}>‹</button>
        <p className="label center">{monthTitle(month)}</p>
        <button type="button" className="btn ghost" aria-label="Следующий месяц" disabled={i <= 0} onClick={() => setMonth(months[i - 1])}>›</button>
      </div>
      <p className="small">Списано: <b>{amount(total(-1), item.currency)}</b> · Пришло: <b>{amount(total(1), item.currency)}</b></p>
      <p className="muted small">Вместе с переводами между своими счетами.</p>
      {!shown.length && <p className="muted small">{data?.to ? 'За этот месяц операций нет.' : 'Операции ещё не загружены.'}</p>}
      {shown.map((r) => (
        <div className="row" key={r.id}>
          <div className="row-main">
            <div className="row-title">{r.description?.replace(/\s+/g, ' ').trim() || '—'}</div>
            <div className="row-sub">{dayMonth(r.date)}{r.comment ? ` · ${r.comment}` : ''}{r.hold ? ' · не проведена' : ''}</div>
          </div>
          <div className="row-value">{amount(r.amount / 100, item.currency, true)}</div>
        </div>
      ))}
    </Sheet>
  )
}

export function MonoCard() {
  const m = useMono()
  const { settings } = useBanks()
  const { accounts } = useData()
  const links = useLinks()
  const [open, setOpen] = useState<string | null>(null)
  if (!settings || !m.saved) return null

  // an empty account is hidden until there is money on it
  const items = monoItems(m.saved)
    .filter((item) => item.balance !== 0)
    .map((item) => ({ item, linked: accounts.find((a) => a.id === links.find((l) => l.hash === item.hash)?.accountId) }))
  const opened = items.find(({ item }) => item.hash === open)?.item

  return (
    <>
      <Card
        title="Mono"
        aside={<IconButton label="Обновить Mono" onClick={refreshMono}><span className={m.busy ? 'spin' : ''}>{Icons.refresh}</span></IconButton>}
      >
        {items.map(({ item, linked }) => (
          <button type="button" key={item.hash} className="row tappable" onClick={() => setOpen(item.hash)}>
            <div className="row-main">
              <div className="row-title">{linked?.name ?? item.label}</div>
              {!linked && <div className="row-sub">не учтён в итоге</div>}
            </div>
            <div className={`row-value ${item.balance < 0 ? 'neg' : ''}`}>{amount(item.balance, item.currency)}</div>
            {Icons.chevron}
          </button>
        ))}
        <p className="muted small">
          Обновлено {dateTime(m.saved.at)}
          {m.left > 0 ? `. Загружаю операции: ещё около ${m.left} мин, пока приложение открыто` : ''}
        </p>
        {m.error && <p className="bad small">{m.error}</p>}
      </Card>
      {opened && <MonoSheet item={opened} onClose={() => setOpen(null)} />}
    </>
  )
}
