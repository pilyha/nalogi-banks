import type { Currency } from './types'

const nf0 = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 0 })
const nf2 = new Intl.NumberFormat('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

/** 1234.5 -> "1 234,50", 120000 -> "120 000" */
export function money(n: number): string {
  const r = Math.round(n * 100) / 100
  return Number.isInteger(r) ? nf0.format(r) : nf2.format(r)
}

export const whole = (n: number) => nf0.format(Math.round(n))

export const SYMBOL: Record<Currency, string> = { UAH: '₴', USD: '$', EUR: '€', PLN: 'zł' }

export function withCur(n: number, c: Currency): string {
  const sign = n < 0 ? '−' : ''
  const abs = money(Math.abs(n))
  return c === 'UAH' ? `${sign}${abs} ₴` : c === 'PLN' ? `${sign}${abs} zł` : `${sign}${SYMBOL[c]}${abs}`
}

export const signed = (n: number) => (n > 0 ? '+' : n < 0 ? '−' : '') + money(Math.abs(n))

/** Accepts "1 234,5", "1234.5", "-200"; returns NaN for anything else. */
export function parseAmount(s: string): number {
  const t = s.replace(/[\s  ]/g, '').replace(',', '.').replace('−', '-')
  if (!/^-?\d*\.?\d+$|^-?\d+\.$/.test(t)) return NaN
  return parseFloat(t)
}

/** Number -> editable text without grouping, decimal comma. */
export const toInput = (n: number | null | undefined) =>
  n == null || Number.isNaN(n) ? '' : String(Math.round(n * 100) / 100).replace('.', ',')

export function dateTime(ms: number): string {
  return new Date(ms).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })
}

/** 0.015 -> "1,5" (as in "1,5%") */
export const pct = (rate: number) => toInput(Math.round(rate * 10000) / 100)
