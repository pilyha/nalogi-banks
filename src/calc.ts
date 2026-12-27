import type { Account, AppData, Currency, MonthData, Rates, TaxKind, YearData } from './types'

export const MONTHS = [
  'Январь', 'Февраль', 'Март', 'Апрель', 'Май', 'Июнь',
  'Июль', 'Август', 'Сентябрь', 'Октябрь', 'Ноябрь', 'Декабрь',
]
export const MONTHS_GEN = [
  'января', 'февраля', 'марта', 'апреля', 'мая', 'июня',
  'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря',
]
export const TAX_LABEL: Record<TaxKind, string> = { en: 'Единый налог', esv: 'ЕСВ', mil: 'Военный сбор' }
export const TAX_SHORT: Record<TaxKind, string> = { en: 'ЕН', esv: 'ЕСВ', mil: 'ВС' }
export const TAX_KINDS: TaxKind[] = ['en', 'esv', 'mil']

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0)

export const monthIncome = (m: MonthData) => sum(m.entries.map((e) => e.amount))

/** One tax of a year, standard or added by the user, in a common shape. */
export interface TaxLine {
  id: string
  name: string
  /** for tight places: «ЕН», «ВС», or the user's own name */
  short: string
  mode: 'percent' | 'fixed'
  rate: number
  /** percent mode: first quarter it applies to */
  from: number
  amounts: number[]
  extra: boolean
}

const NO_AMOUNTS = [0, 0, 0, 0]

/** Every tax of the year: ЕН, ЕСВ, военный сбор, then the user's own. */
export function yearTaxes(y: YearData): TaxLine[] {
  const std = (id: TaxKind, mode: TaxLine['mode'], rate: number, amounts: number[]): TaxLine =>
    ({ id, name: TAX_LABEL[id], short: TAX_SHORT[id], mode, rate, from: 0, amounts, extra: false })
  return [
    std('en', 'percent', y.enRate, NO_AMOUNTS),
    std('esv', 'fixed', 0, y.esv),
    std('mil', 'percent', y.milRate, NO_AMOUNTS),
    ...y.extra.map((t) => ({ ...t, short: t.name, extra: true })),
  ]
}

/** The taxes worth showing: the military levy only for years that have it. */
export const shownTaxes = (y: YearData) => yearTaxes(y).filter((t) => t.id !== 'mil' || t.rate > 0)

export interface QuarterCalc {
  income: number
  usd: number
  en: number
  esv: number
  mil: number
  /** every tax of the year by id, the user's own included */
  byTax: Record<string, number>
  total: number
}

/** Taxes for quarter q (0..3), computed month by month like the spreadsheet. */
export function quarterCalc(y: YearData, q: number): QuarterCalc {
  const months = y.months.slice(q * 3, q * 3 + 3)
  const incomes = months.map(monthIncome)
  const byTax: Record<string, number> = {}
  for (const t of yearTaxes(y)) {
    byTax[t.id] = t.mode === 'fixed' ? t.amounts[q] ?? 0 : q < t.from ? 0 : sum(incomes.map((i) => i * t.rate))
  }
  const { en, esv, mil } = byTax
  return {
    income: sum(incomes),
    usd: sum(months.map((m) => m.usd ?? 0)),
    en,
    esv,
    mil,
    byTax,
    total: en + esv + mil + sum(y.extra.map((t) => byTax[t.id])),
  }
}

export function yearCalc(y: YearData): QuarterCalc & { quarters: QuarterCalc[] } {
  const quarters = [0, 1, 2, 3].map((q) => quarterCalc(y, q))
  const pick = (k: 'income' | 'usd' | 'en' | 'esv' | 'mil' | 'total') => sum(quarters.map((x) => x[k]))
  return {
    quarters,
    income: pick('income'),
    usd: pick('usd'),
    en: pick('en'),
    esv: pick('esv'),
    mil: pick('mil'),
    byTax: Object.fromEntries(Object.keys(quarters[0].byTax).map((id) => [id, sum(quarters.map((x) => x.byTax[id]))])),
    total: pick('total'),
  }
}

export function sortedYears(data: AppData): YearData[] {
  return Object.values(data.years).sort((a, b) => a.year - b.year)
}

/** ₴ per one unit of the currency; accounts are valued at the bank's buy rate. */
export function rateToUAH(c: Currency, r: Rates | null): number {
  if (c === 'UAH') return 1
  if (!r) return 0
  if (c === 'USD') return r.usd.buy
  if (c === 'EUR') return r.eur.buy
  return r.pln.cross
}

export const accountUAH = (a: Account, r: Rates | null) => a.balance * rateToUAH(a.currency, r)

export function accountsTotal(accounts: Account[], r: Rates | null) {
  const uah = sum(accounts.map((a) => accountUAH(a, r)))
  return {
    uah,
    usd: r ? uah / r.usd.sell : 0,
    eur: r ? uah / r.eur.sell : 0,
  }
}

export interface UnpaidItem {
  year: number
  q: number
  /** tax id */
  kind: string
  short: string
  amount: number
  /** the quarter has not ended yet, so the amount still grows */
  current: boolean
}

/** Taxes of quarters that have already started and are not marked as paid. */
export function unpaidTaxes(data: AppData, now = new Date()): UnpaidItem[] {
  const out: UnpaidItem[] = []
  const nowIdx = now.getFullYear() * 4 + Math.floor(now.getMonth() / 3)
  for (const y of sortedYears(data)) {
    for (let q = 0; q < 4; q++) {
      const idx = y.year * 4 + q
      if (idx > nowIdx) continue
      const c = quarterCalc(y, q)
      for (const t of yearTaxes(y)) {
        const amount = c.byTax[t.id]
        if (amount > 0.005 && !y.paid[t.id]?.[q]) {
          out.push({ year: y.year, q, kind: t.id, short: t.short, amount, current: idx === nowIdx })
        }
      }
    }
  }
  return out
}

export interface MonthEndRow {
  year: number
  month: number
  balance: number
  income: number
  /** change against the previous month */
  change: number | null
  /** taxes that left the accounts this month (quarters marked as paid) */
  taxes: number
  /** previous balance + income − taxes − this balance: roughly what was spent, taxes excluded */
  spent: number | null
}

/** Month the quarter's taxes were paid in, as year × 12 + month. */
export const paidMonthIndex = (y: YearData, q: number) => y.year * 12 + q * 3 + 2 + (y.paidMonth[q] ?? 1)

/** Taxes marked as paid, by the month they left the accounts (year × 12 + month). */
export function taxesTakenByMonth(data: AppData): Map<number, number> {
  const out = new Map<number, number>()
  for (const y of sortedYears(data)) {
    for (let q = 0; q < 4; q++) {
      const c = quarterCalc(y, q)
      const paid = sum(yearTaxes(y).filter((t) => y.paid[t.id]?.[q]).map((t) => c.byTax[t.id]))
      if (!paid) continue
      const m = paidMonthIndex(y, q)
      out.set(m, (out.get(m) ?? 0) + paid)
    }
  }
  return out
}

/** Month-end balances in chronological order, with change and approximate spending. */
export function monthEndRows(data: AppData): MonthEndRow[] {
  const taken = taxesTakenByMonth(data)
  const rows: MonthEndRow[] = []
  let prev: { year: number; month: number; balance: number } | null = null
  for (const y of sortedYears(data)) {
    y.monthEnd.forEach((bal, m) => {
      if (bal == null) return
      const income = monthIncome(y.months[m])
      const taxes = taken.get(y.year * 12 + m) ?? 0
      const adjacent = prev && (prev.year * 12 + prev.month) === y.year * 12 + m - 1
      rows.push({
        year: y.year,
        month: m,
        balance: bal,
        income,
        taxes,
        change: adjacent ? bal - prev!.balance : null,
        spent: adjacent ? prev!.balance + income - taxes - bal : null,
      })
      prev = { year: y.year, month: m, balance: bal }
    })
  }
  return rows
}

/** A fixed amount for a new year: the largest of last year's quarters. */
const carry = (amounts: number[]) => {
  const v = Math.max(0, ...amounts)
  return [v, v, v, v]
}

export function newYear(year: number, prev?: YearData): YearData {
  const flags = () => [false, false, false, false]
  const extra = (prev?.extra ?? []).map((t) => ({ ...t, from: 0, amounts: carry(t.amounts) }))
  return {
    year,
    enRate: prev?.enRate ?? 0.05,
    milRate: prev?.milRate ?? 0.01,
    esv: prev ? carry(prev.esv) : [0, 0, 0, 0],
    extra,
    months: Array.from({ length: 12 }, () => ({ entries: [], usd: null })),
    paid: { en: flags(), esv: flags(), mil: flags(), ...Object.fromEntries(extra.map((t) => [t.id, flags()])) },
    paidMonth: [1, 1, 1, 1],
    monthEnd: Array(12).fill(null),
  }
}

export const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4)

/** Adds the year (rates copied from the closest earlier year) when it does not exist yet. */
export function ensureYear(d: AppData, year: number) {
  if (d.years[year]) return
  const prev = sortedYears(d).filter((y) => y.year < year).pop()
  d.years[year] = newYear(year, prev)
}
