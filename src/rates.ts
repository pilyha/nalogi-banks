import type { Rates } from './types'

const URL = 'https://api.monobank.ua/bank/currency'
const UAH = 980
const CODES = { usd: 840, eur: 978, pln: 985 }

interface MonoRate {
  currencyCodeA: number
  currencyCodeB: number
  date: number
  rateBuy?: number
  rateSell?: number
  rateCross?: number
}

/** Monobank's public rates.  Looked up by ISO currency code, never by position in the list. */
export async function fetchMonoRates(): Promise<Rates> {
  const res = await fetch(URL, { cache: 'no-store' })
  if (res.status === 429) throw new Error('Монобанк ограничивает частые запросы — попробуйте через пару минут')
  if (!res.ok) throw new Error(`Монобанк ответил ошибкой ${res.status}`)
  const list: MonoRate[] = await res.json()
  const find = (code: number) => {
    const r = list.find((x) => x.currencyCodeA === code && x.currencyCodeB === UAH)
    if (!r) throw new Error('В ответе Монобанка нет нужной валюты')
    return r
  }
  const usd = find(CODES.usd)
  const eur = find(CODES.eur)
  const pln = find(CODES.pln)
  const mid = (r: MonoRate) => r.rateCross ?? ((r.rateBuy ?? 0) + (r.rateSell ?? 0)) / 2
  if (!usd.rateBuy || !usd.rateSell || !eur.rateBuy || !eur.rateSell) throw new Error('Неполный ответ Монобанка')
  return {
    usd: { buy: usd.rateBuy, sell: usd.rateSell },
    eur: { buy: eur.rateBuy, sell: eur.rateSell },
    pln: { cross: mid(pln) },
    date: Math.max(usd.date, eur.date, pln.date),
    fetchedAt: Date.now(),
    source: 'monobank',
  }
}

/** Rates older than this are refreshed automatically when the app opens. */
export const STALE_MS = 15 * 60 * 1000
