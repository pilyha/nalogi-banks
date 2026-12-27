import { useSyncExternalStore } from 'react'
import { newYear } from './calc'
import type { AppData, ExtraTax, SpendingRules, YearData } from './types'

export const KEY = 'nalogi-data-v1'

function emptyData(): AppData {
  const year = new Date().getFullYear()
  return { app: 'nalogi', version: 1, years: { [year]: newYear(year) }, accounts: [], rates: null }
}

function normalizeRules(raw: any): SpendingRules | null {
  const strings = (x: any): Record<string, string> =>
    Object.fromEntries(Object.entries(x && typeof x === 'object' ? x : {}).filter((e): e is [string, string] => typeof e[1] === 'string'))
  const rules = { ops: strings(raw?.ops), merchants: strings(raw?.merchants) }
  return Object.keys(rules.ops).length || Object.keys(rules.merchants).length ? rules : null
}

/** Fills in anything missing so older or hand-made files still load. */
export function normalize(raw: any): AppData {
  if (!raw || raw.app !== 'nalogi' || typeof raw.years !== 'object') {
    throw new Error('Это не файл приложения «Налоги»')
  }
  const years: Record<string, YearData> = {}
  for (const [key, y] of Object.entries<any>(raw.years)) {
    const base = newYear(Number(key))
    const flags = (xs: any) => [0, 1, 2, 3].map((i) => Boolean(xs?.[i]))
    const quarters = (xs: any) => [0, 1, 2, 3].map((i) => Number(xs?.[i] ?? 0) || 0)
    const extra: ExtraTax[] = (Array.isArray(y.extra) ? y.extra : []).map((t: any, i: number) => ({
      id: String(t?.id ?? `x${key}-${i}`),
      name: String(t?.name ?? '').trim() || 'Налог',
      mode: t?.mode === 'fixed' ? 'fixed' : 'percent',
      rate: Number(t?.rate) || 0,
      from: [0, 1, 2, 3].includes(t?.from) ? t.from : 0,
      amounts: quarters(t?.amounts),
    }))
    years[key] = {
      year: Number(key),
      enRate: Number(y.enRate ?? base.enRate),
      milRate: Number(y.milRate ?? base.milRate),
      esv: quarters(y.esv),
      extra,
      months: base.months.map((m, i) => {
        const src = y.months?.[i]
        if (!src) return m
        return {
          entries: (src.entries ?? []).map((e: any, k: number) => ({
            id: String(e.id ?? `${key}-${i}-${k}`),
            amount: Number(e.amount) || 0,
            ...(e.note ? { note: String(e.note) } : {}),
          })),
          usd: src.usd == null ? null : Number(src.usd),
        }
      }),
      paid: {
        en: flags(y.paid?.en),
        esv: flags(y.paid?.esv),
        mil: flags(y.paid?.mil),
        ...Object.fromEntries(extra.map((t) => [t.id, flags(y.paid?.[t.id])])),
      },
      paidMonth: [0, 1, 2, 3].map((i) => {
        const m = Number(y.paidMonth?.[i])
        return Number.isInteger(m) && m >= 0 && m <= 12 ? m : 1
      }),
      monthEnd: base.monthEnd.map((_, i) => (y.monthEnd?.[i] == null ? null : Number(y.monthEnd[i]))),
    }
  }
  if (!Object.keys(years).length) Object.assign(years, emptyData().years)
  const spending = normalizeRules(raw.spending)
  return {
    app: 'nalogi',
    version: 1,
    exportedAt: typeof raw.exportedAt === 'string' ? raw.exportedAt : undefined,
    lastBackupAt: raw.lastBackupAt,
    updatedAt: typeof raw.updatedAt === 'number' ? raw.updatedAt : undefined,
    editedAt: typeof raw.editedAt === 'number' ? raw.editedAt : undefined,
    years,
    accounts: (raw.accounts ?? []).map((a: any, i: number) => ({
      id: String(a.id ?? `a${i}`),
      name: String(a.name ?? 'Счёт'),
      currency: ['UAH', 'USD', 'EUR', 'PLN'].includes(a.currency) ? a.currency : 'UAH',
      balance: Number(a.balance) || 0,
      ...(a.kind === 'cash' || a.kind === 'crypto' ? { kind: a.kind } : {}),
    })),
    rates: raw.rates?.usd && raw.rates?.eur && raw.rates?.pln ? raw.rates : null,
    ...(spending ? { spending } : {}),
  }
}

function load(): AppData {
  try {
    const s = localStorage.getItem(KEY)
    if (s) return normalize(JSON.parse(s))
  } catch {
    /* fall through to empty data */
  }
  return emptyData()
}

let state: AppData = load()
let saveError = false
const listeners = new Set<() => void>()

function persist() {
  try {
    localStorage.setItem(KEY, JSON.stringify(state))
    saveError = false
  } catch {
    saveError = true
  }
}

export function getData() {
  return state
}

let versionFloor = () => 0
/** Sync tells the store which version it last agreed on, so new versions always land above it. */
export function setVersionFloor(fn: () => number) {
  versionFloor = fn
}

/** A version newer than anything seen here, even if this device's clock lags behind. */
export function nextVersion() {
  return Math.max(Date.now(), (state.updatedAt ?? 0) + 1, versionFloor() + 1)
}

/** Gives data saved before versions existed a version (without counting it as an edit). */
export function stampVersion(): AppData {
  if (state.updatedAt) return state
  state = { ...state, updatedAt: nextVersion() }
  persist()
  listeners.forEach((l) => l())
  return state
}

/** Mutate a copy of the data and save it.  `touch: false` for changes the user didn't make (rates, backups). */
export function update(fn: (draft: AppData) => void, { touch = true } = {}) {
  const draft = structuredClone(state)
  fn(draft)
  if (touch) {
    draft.updatedAt = nextVersion()
    draft.editedAt = Date.now()
  }
  state = draft
  persist()
  listeners.forEach((l) => l())
}

export function replaceData(next: AppData) {
  state = next
  persist()
  listeners.forEach((l) => l())
}

// The installed app and a browser tab share this storage; keep each window up to date
// so one never saves (and syncs) a stale copy over the other's changes.
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e) => {
    if (e.key !== KEY || !e.newValue) return
    try {
      state = normalize(JSON.parse(e.newValue))
      listeners.forEach((l) => l())
    } catch {
      /* ignore a malformed write */
    }
  })
}

export function subscribe(l: () => void) {
  listeners.add(l)
  return () => {
    listeners.delete(l)
  }
}

export function useData(): AppData {
  return useSyncExternalStore(subscribe, () => state)
}

export const hadSaveError = () => saveError

/** Ask the browser not to evict our storage (honoured for home-screen apps). */
export function requestPersistence() {
  navigator.storage?.persist?.().catch(() => {})
}

export function isEmpty(d: AppData) {
  return !d.accounts.length && Object.values(d.years).every((y) => y.months.every((m) => !m.entries.length))
}
