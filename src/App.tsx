import { useEffect, useState, type ReactNode } from 'react'
import { initBanks } from './banks/erste'
import { startLinks } from './banks/links'
import { initMono } from './banks/mono'
import { ensureYear, sortedYears } from './calc'
import { getData, requestPersistence, update, useData } from './store'
import { Accounts } from './ui/Accounts'
import { Balances } from './ui/Balances'
import { Icons, Segmented, Toaster } from './ui/common'
import { Dashboard } from './ui/Dashboard'
import { Income } from './ui/Income'
import { Settings } from './ui/Settings'
import { Spending } from './ui/Spending'
import { Taxes } from './ui/Taxes'
import { refreshIfStale } from './ui/useRates'
import { startAutoSync } from './sync'

type Tab = 'home' | 'income' | 'spending' | 'taxes' | 'accounts'
type AccountsView = 'now' | 'months'

const TABS: { id: Tab; label: string; icon: ReactNode }[] = [
  { id: 'home', label: 'Главная', icon: Icons.home },
  { id: 'income', label: 'Доходы', icon: Icons.income },
  { id: 'spending', label: 'Траты', icon: Icons.spending },
  { id: 'taxes', label: 'Налоги', icon: Icons.taxes },
  { id: 'accounts', label: 'Счета', icon: Icons.accounts },
]
const ACCOUNTS_VIEWS: { value: AccountsView; label: string }[] = [
  { value: 'now', label: 'Счета' },
  { value: 'months', label: 'Остатки по месяцам' },
]

export function App() {
  const data = useData()
  const [tab, setTab] = useState<Tab>('home')
  const [accountsView, setAccountsView] = useState<AccountsView>('now')
  const [settings, setSettings] = useState(false)
  const [year, setYear] = useState(() => new Date().getFullYear())

  useEffect(() => {
    requestPersistence()
    // a new calendar year appears on its own, with last year's rates
    const now = new Date().getFullYear()
    if (!getData().years[now] && sortedYears(getData()).some((y) => y.year < now)) {
      update((d) => ensureYear(d, now), { touch: false })
    }
    refreshIfStale()
    startAutoSync()
    startLinks()
    initBanks()
    initMono()
    const onVisible = () => document.visibilityState === 'visible' && refreshIfStale()
    document.addEventListener('visibilitychange', onVisible)
    return () => document.removeEventListener('visibilitychange', onVisible)
  }, [])

  useEffect(() => {
    window.scrollTo(0, 0)
  }, [tab, accountsView])

  // the selected year may disappear after a delete or an import
  const years = sortedYears(data)
  const shownYear = data.years[year] ? year : years[years.length - 1].year
  const accountsSwitch = <div className="page-switch"><Segmented options={ACCOUNTS_VIEWS} value={accountsView} onChange={setAccountsView} /></div>

  return (
    <>
      {tab === 'home' && (
        <Dashboard
          openSettings={() => setSettings(true)}
          goTaxes={(y) => {
            setYear(y)
            setTab('taxes')
          }}
        />
      )}
      {tab === 'income' && <Income year={shownYear} setYear={setYear} />}
      {tab === 'taxes' && <Taxes year={shownYear} setYear={setYear} />}
      {tab === 'spending' && <Spending openSettings={() => setSettings(true)} />}
      {tab === 'accounts' && accountsView === 'now' && <Accounts head={accountsSwitch} />}
      {tab === 'accounts' && accountsView === 'months' && <Balances head={accountsSwitch} year={shownYear} setYear={setYear} />}

      <nav className="tabbar">
        {TABS.map((t) => (
          <button key={t.id} type="button" className={tab === t.id ? 'on' : ''} onClick={() => setTab(t.id)} aria-current={tab === t.id ? 'page' : undefined}>
            {t.icon}
            <span>{t.label}</span>
          </button>
        ))}
      </nav>
      {settings && <Settings onClose={() => setSettings(false)} />}
      <Toaster />
    </>
  )
}
