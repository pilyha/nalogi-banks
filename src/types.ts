export type Currency = 'UAH' | 'USD' | 'EUR' | 'PLN'

export interface IncomeEntry {
  id: string
  amount: number
  note?: string
}

export interface MonthData {
  entries: IncomeEntry[]
  /** the same income in dollars, as received before conversion */
  usd: number | null
}

export type TaxKind = 'en' | 'esv' | 'mil'

/** A tax the user added: a share of each month's income, or a fixed amount per quarter. */
export interface ExtraTax {
  id: string
  name: string
  mode: 'percent' | 'fixed'
  /** percent mode, 0.02 = 2% */
  rate: number
  /** percent mode: the first quarter (0..3) it applies to — a tax can start mid-year */
  from: number
  /** fixed mode, ₴ per quarter */
  amounts: number[]
}

export interface YearData {
  year: number
  /** единый налог, 0.05 = 5% */
  enRate: number
  /** военный сбор, 0.01 = 1% */
  milRate: number
  /** ЕСВ per quarter, fixed amounts */
  esv: number[]
  /** taxes added by the user, after the three standard ones */
  extra: ExtraTax[]
  months: MonthData[]
  /** per tax id (en, esv, mil or an extra tax's id), per quarter */
  paid: Record<TaxKind, boolean[]> & Record<string, boolean[]>
  /**
   * when the quarter's paid taxes left the accounts, in months after the quarter's last month
   * (0 = its last month, 1 = the month after); missing = 1
   */
  paidMonth: number[]
  /** total money left at the end of each month, ₴ */
  monthEnd: (number | null)[]
}

/** Where the money is, for grouping on the Accounts tab. */
export type AccountKind = 'bank' | 'cash' | 'crypto'

export interface Account {
  id: string
  name: string
  currency: Currency
  balance: number
  /** missing = 'bank', an ordinary account */
  kind?: AccountKind
}

export interface Rates {
  usd: { buy: number; sell: number }
  eur: { buy: number; sell: number }
  pln: { cross: number }
  /** unix seconds of the bank's quote */
  date: number
  /** ms when the app fetched it */
  fetchedAt: number
  source: 'monobank' | 'excel'
}

/** The user's corrections to what operations were spent on; the values are category ids. */
export interface SpendingRules {
  /** by operation */
  ops: Record<string, string>
  /** by merchant, for its every operation */
  merchants: Record<string, string>
}

export interface AppData {
  app: 'nalogi'
  version: 1
  exportedAt?: string
  lastBackupAt?: number
  /** version for sync: grows with every edit or import on any device (rate refreshes don't count) */
  updatedAt?: number
  /** wall-clock time of the last edit contained in this data — compared with a file's save time on import */
  editedAt?: number
  years: Record<string, YearData>
  accounts: Account[]
  rates: Rates | null
  spending?: SpendingRules
}
