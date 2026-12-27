import { accountsTotal, monthEndRows, shownTaxes, unpaidTaxes, yearCalc, type UnpaidItem } from '../calc'
import { dateTime, money, whole } from '../format'
import { isEmpty, useData } from '../store'
import { BalanceChart } from './BalanceChart'
import { Card, IconButton, Icons, Page } from './common'
import { useRates } from './useRates'
import { useSync } from '../sync'
import { ConflictBanner, syncLine } from './SyncPanel'

const BACKUP_REMIND_MS = 14 * 24 * 3600 * 1000

function isIOSBrowserTab() {
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent)
  return ios && !(navigator as any).standalone && !matchMedia('(display-mode: standalone)').matches
}

export function Dashboard({ openSettings, goTaxes }: { openSettings: () => void; goTaxes: (year: number) => void }) {
  const data = useData()
  const { refresh, loading } = useRates()
  const sync = useSync()
  const total = accountsTotal(data.accounts, data.rates)
  const unpaid = unpaidTaxes(data)
  const unpaidSum = unpaid.reduce((a, u) => a + u.amount, 0)
  const year = new Date().getFullYear()
  const yd = data.years[year]
  const yc = yd ? yearCalc(yd) : null
  const rows = monthEndRows(data).slice(-12)
  const empty = isEmpty(data)

  const groups = new Map<string, UnpaidItem[]>()
  for (const u of unpaid) {
    const k = `${u.year}-${u.q}`
    groups.set(k, [...(groups.get(k) ?? []), u])
  }

  const lastSafe = Math.max(data.lastBackupAt ?? 0, sync.kind === 'idle' ? sync.at ?? 0 : 0)
  const backupDue = !empty && Date.now() - lastSafe > BACKUP_REMIND_MS
  const r = data.rates

  return (
    <Page title="Налоги" action={<IconButton label="Настройки и экспорт" onClick={openSettings}>{Icons.gear}</IconButton>}>
      {isIOSBrowserTab() && (
        <div className="banner">
          <strong>Установи приложение:</strong> нажми «Поделиться» → «На экран „Домой“». Данные в установленном приложении хранятся отдельно от Safari — импортируй их уже там.
        </div>
      )}
      <ConflictBanner />
      {sync.kind === 'error' && (
        <button type="button" className="banner warn" onClick={openSettings}>
          {syncLine(sync)} ›
        </button>
      )}
      {empty && (
        <Card title="Начало">
          <p className="small">Перенеси данные из Excel: открой ⚙︎ → «Импорт» и выбери файл <b>Налоги-импорт.json</b>.</p>
          <button type="button" className="btn primary" onClick={openSettings}>Открыть импорт</button>
        </Card>
      )}
      {backupDue && (
        <button type="button" className="banner warn" onClick={openSettings}>
          Давно не было резервной копии. Данные хранятся только на этом телефоне — выгрузи Excel ›
        </button>
      )}

      <Card title="Капитал">
        <div className="hero">{whole(total.uah)} ₴</div>
        <div className="muted">≈ ${whole(total.usd)} · ≈ €{whole(total.eur)}</div>
        {unpaidSum > 0 && (
          <div className="kv-list">
            <div className="kv"><span>Неоплаченные налоги</span><span>−{money(unpaidSum)} ₴</span></div>
            <div className="kv strong"><span>Свободно</span><span>{whole(total.uah - unpaidSum)} ₴</span></div>
          </div>
        )}
      </Card>

      <Card title="К оплате">
        {groups.size === 0 && <p className="ok">✓ Все налоги отмечены как оплаченные</p>}
        {[...groups.values()].map((items) => {
          const { year: y, q, current } = items[0]
          const s = items.reduce((a, u) => a + u.amount, 0)
          return (
            <button type="button" key={`${y}-${q}`} className="row tappable" onClick={() => goTaxes(y)}>
              <div className="row-main">
                <div className="row-title">
                  {q + 1} квартал {y} {current && <span className="pill">идёт</span>}
                </div>
                <div className="row-sub">{items.map((u) => `${u.short} ${money(u.amount)}`).join(' · ')}</div>
              </div>
              <div className="row-value">{money(s)} ₴</div>
              {Icons.chevron}
            </button>
          )
        })}
      </Card>

      {yc && (
        <Card title={`${year} год`}>
          <div className="kv-list">
            <div className="kv"><span>Доход</span><span>{money(yc.income)} ₴{yc.usd ? ` · $${whole(yc.usd)}` : ''}</span></div>
            {shownTaxes(yd).map((t) => (
              <div className="kv" key={t.id}><span>{t.name}</span><span>{money(yc.byTax[t.id])} ₴</span></div>
            ))}
            <div className="kv strong"><span>Налоги за год</span><span>{money(yc.total)} ₴</span></div>
          </div>
        </Card>
      )}

      <Card title="Остаток на конец месяца">
        <BalanceChart rows={rows} />
      </Card>

      <Card
        title="Курс Монобанка"
        aside={<IconButton label="Обновить курс" onClick={refresh}><span className={loading ? 'spin' : ''}>{Icons.refresh}</span></IconButton>}
      >
        {r ? (
          <>
            <div className="rates">
              <div><span className="muted">USD</span><b>{r.usd.buy.toFixed(2)}</b><span className="muted">/ {r.usd.sell.toFixed(2)}</span></div>
              <div><span className="muted">EUR</span><b>{r.eur.buy.toFixed(2)}</b><span className="muted">/ {r.eur.sell.toFixed(2)}</span></div>
              <div><span className="muted">PLN</span><b>{r.pln.cross.toFixed(2)}</b></div>
            </div>
            <p className="muted small">
              покупка / продажа · {r.source === 'excel' ? 'курс из Excel' : `обновлено ${dateTime(r.fetchedAt)}`}
            </p>
          </>
        ) : (
          <p className="muted small">Курс ещё не загружен — нужен интернет.</p>
        )}
      </Card>
      {sync.kind !== 'off' && sync.kind !== 'error' && <p className="muted small center">☁︎ {syncLine(sync)}</p>}
    </Page>
  )
}
