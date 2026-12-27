import { useSyncExternalStore } from 'react'
import { BankError, call, getBanks, subscribeBanks } from './erste'

/*
 * Monobank through our Cloudflare Worker, which holds the personal token.
 *
 * Balances of every card, FOP account and jar come in one call.  Operations come
 * one call a minute, at most 31 days and 500 rows each, so they are fetched one
 * window at a time while the app is open: recent days first, then further back.
 * Rows are kept as Monobank sent them, on this device only.
 */

const STATE_KEY = 'nalogi-mono-v1'
const CALL_KEY = 'nalogi-mono-call-v1'
const DAY = 86400
/** a window well inside Monobank's limit of 31 days and 1 hour */
const WINDOW = 30 * DAY
const PAGE = 500
/** history to load, days back */
const HISTORY = 365 * DAY
/** read again before the newest known operation: holds settle or disappear */
const OVERLAP = 10 * DAY
/** an account this many windows without a single operation is not asked further back */
export const EMPTY_LIMIT = 3
const CALL_GAP = 61_000
const INFO_GAP = 5 * 60_000
const FRESH = 3600

export interface MonoAccount {
  id: string
  type: string
  currencyCode: number
  /** kopecks, with the credit limit inside */
  balance: number
  creditLimit: number
  iban: string | null
  last4: string | null
}

export interface MonoJar {
  id: string
  title: string
  currencyCode: number
  balance: number
}

/** An operation as Monobank returns it (only the fields we read are typed). */
export interface MonoRow {
  id: string
  time: number
  description?: string
  mcc?: number
  hold?: boolean
  /** kopecks in the account's currency, negative is money out */
  amount: number
  counterIban?: string
  comment?: string
}

export interface MonoData {
  id: string
  rows: MonoRow[]
  /** operations are complete between these two moments, unix seconds */
  from?: number
  to?: number
  /** how many windows in a row, going back, had no operations */
  empty?: number
  /** a window whose first page was full: the rest of it comes next */
  partial?: Window
}

export interface Window {
  from: number
  to: number
  /** the window's own end, while `to` moves back page by page */
  end: number
}

interface Saved {
  accounts: MonoAccount[]
  jars: MonoJar[]
  at: number
}

export interface MonoState {
  saved: Saved | null
  data: Record<string, MonoData>
  busy: boolean
  /** statement windows still to load */
  left: number
  error: string | null
}

/* ---------- pure logic, see tools/mono-test.ts ---------- */

/** The next statement request to make, most useful first; null when everything is loaded. */
export function nextWindow(ids: string[], data: Record<string, MonoData>, now: number): { id: string; window: Window } | null {
  const window = (from: number, to: number): Window => ({ from, to, end: to })
  const partial = ids.find((id) => data[id]?.partial)
  if (partial) return { id: partial, window: data[partial].partial! }
  const unknown = ids.find((id) => data[id]?.to == null)
  if (unknown) return { id: unknown, window: window(now - WINDOW, now) }
  const stale = ids.find((id) => now - data[id].to! > FRESH)
  if (stale) {
    const from = data[stale].to! - OVERLAP
    return { id: stale, window: window(from, Math.min(now, from + WINDOW)) }
  }
  const back = ids
    .filter((id) => data[id].from! > now - HISTORY && (data[id].empty ?? 0) < EMPTY_LIMIT)
    .sort((a, b) => data[b].from! - data[a].from!)[0]
  return back ? { id: back, window: window(data[back].from! - WINDOW, data[back].from!) } : null
}

/** Adds one page of a window to what is stored. */
export function addPage(data: MonoData, w: Window, page: MonoRow[]): MonoData {
  const oldest = page.length ? Math.min(...page.map((r) => r.time)) : w.from
  const more = page.length >= PAGE && oldest > w.from && oldest < w.to
  const covered = more ? oldest : w.from - 1
  const got = new Set(page.map((r) => r.id))
  // a hold that the bank no longer returns was cancelled or came back as another row
  const kept = data.rows.filter((r) => !got.has(r.id) && !(r.hold && r.time > covered && r.time <= w.to))
  const rows = [...kept, ...page].sort((a, b) => b.time - a.time)
  if (more) return { ...data, rows, partial: { ...w, to: oldest } }
  const back = data.from != null && w.from < data.from
  const wasEmpty = !rows.some((r) => r.time >= w.from && r.time <= w.end)
  return {
    ...data,
    rows,
    partial: undefined,
    from: Math.min(data.from ?? w.from, w.from),
    to: Math.max(data.to ?? w.end, w.end),
    empty: data.from == null || back ? (wasEmpty ? (data.empty ?? 0) + 1 : 0) : data.empty,
  }
}

/** Statement requests left, about one minute each. */
export function windowsLeft(ids: string[], data: Record<string, MonoData>, now: number): number {
  let n = 0
  for (const id of ids) {
    const d = data[id]
    if (d?.to == null) n += 1
    else if (d.partial || now - d.to > FRESH) n += 1
    if ((d?.empty ?? 0) < EMPTY_LIMIT) n += Math.max(0, Math.ceil(((d?.from ?? now - WINDOW) - (now - HISTORY)) / WINDOW))
  }
  return n
}

export const CODES: Record<number, string> = { 980: 'UAH', 840: 'USD', 978: 'EUR', 985: 'PLN' }
const TYPES: Record<string, string> = {
  black: 'Чёрная', white: 'Белая', platinum: 'Платиновая', iron: 'Железная', yellow: 'Детская', fop: 'ФОП', eAid: 'єПідтримка',
}

/** A Monobank card or account as the rest of the app sees it.  Jars are left out: the user doesn't count or want to see them. */
export interface MonoItem {
  hash: string
  id: string
  label: string
  currency: string
  /** own money: the credit limit is not ours */
  balance: number
}

export function monoItems(saved: Pick<Saved, 'accounts'> | null): MonoItem[] {
  if (!saved) return []
  const currency = (code: number) => CODES[code] ?? String(code)
  return saved.accounts.map((a) => ({
    hash: `mono:${a.id}`, id: a.id, currency: currency(a.currencyCode),
    // FOP accounts may have no card: the end of the IBAN tells them apart
    label: [TYPES[a.type] ?? a.type, a.last4 ?? a.iban?.slice(-4)].filter(Boolean).join(' ·'),
    balance: (a.balance - a.creditLimit) / 100,
  }))
}

const kyivDay = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Kyiv' })
/** "2026-12-24": Monobank's day, whatever time zone the phone is in */
export const rowDate = (r: MonoRow) => kyivDay.format(r.time * 1000)

/* ---------- storage ---------- */

const read = <T,>(key: string): T | null => {
  try {
    return JSON.parse(localStorage.getItem(key) ?? 'null') as T | null
  } catch {
    return null
  }
}
const write = (key: string, v: unknown) => {
  try {
    if (v == null) localStorage.removeItem(key)
    else localStorage.setItem(key, JSON.stringify(v))
  } catch {
    /* storage unavailable: kept in memory only */
  }
}

let dbPromise: Promise<IDBDatabase> | null = null
function db(): Promise<IDBDatabase> {
  dbPromise ??= new Promise((resolve, reject) => {
    const req = indexedDB.open('nalogi-mono', 1)
    req.onupgradeneeded = () => req.result.createObjectStore('accounts', { keyPath: 'id' })
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
  return dbPromise
}
async function dbRun<T>(mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const store = (await db()).transaction('accounts', mode).objectStore('accounts')
  return new Promise((resolve, reject) => {
    const req = run(store)
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

/* ---------- state ---------- */

let state: MonoState = { saved: read<Saved>(STATE_KEY), data: {}, busy: false, left: 0, error: null }
const listeners = new Set<() => void>()
function setState(patch: Partial<MonoState>) {
  state = { ...state, ...patch }
  listeners.forEach((l) => l())
}
export const subscribeMono = (l: () => void) => {
  listeners.add(l)
  return () => {
    listeners.delete(l)
  }
}
export const getMono = () => state
export const useMono = () => useSyncExternalStore(subscribeMono, () => state)

const nowSec = () => Math.floor(Date.now() / 1000)
const cardIds = () => (state.saved?.accounts ?? []).map((a) => a.id)
const text = (e: unknown) => (e instanceof Error ? e.message : String(e))
const limited = (e: unknown) => e instanceof BankError && e.code === 'MONO_RATE_LIMIT'

/* ---------- loading ---------- */

/** Balances of everything; false when it failed.  A new token is saved in the Worker on the way. */
async function loadInfo(token?: string): Promise<boolean> {
  setState({ busy: true, error: null })
  try {
    const info = await call<{ accounts: MonoAccount[]; jars: MonoJar[] }>(token ? '/keys/mono' : '/mono/client-info', token ? { token } : undefined)
    const saved = { ...info, at: Date.now() }
    write(STATE_KEY, saved)
    setState({ saved })
    return true
  } catch (e) {
    setState({ error: limited(e) ? 'Mono отвечает раз в минуту: попробуй чуть позже' : text(e) })
    return false
  } finally {
    setState({ busy: false })
  }
}

let timer: ReturnType<typeof setTimeout> | null = null
let loading = false

/** Makes the next statement request when a minute has passed since the last one; stops when nothing is left. */
function schedule() {
  if (timer || loading || !started || !state.saved || !getBanks().settings) return
  if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return
  const left = windowsLeft(cardIds(), state.data, nowSec())
  if (left !== state.left) setState({ left })
  if (!nextWindow(cardIds(), state.data, nowSec())) return
  const wait = Math.max(0, (read<number>(CALL_KEY) ?? 0) + CALL_GAP - Date.now())
  timer = setTimeout(async () => {
    timer = null
    // another window of the app may have used this minute
    if ((read<number>(CALL_KEY) ?? 0) + CALL_GAP > Date.now()) return schedule()
    loading = true
    const again = await step()
    loading = false
    if (again) schedule()
  }, Math.min(wait, CALL_GAP))
}

async function step(): Promise<boolean> {
  const next = nextWindow(cardIds(), state.data, nowSec())
  if (!next) return false
  const { id, window: w } = next
  write(CALL_KEY, Date.now())
  try {
    const page = await call<MonoRow[]>(`/mono/statement/${id}/${w.from}/${w.to}`)
    if (!cardIds().includes(id)) return false // disconnected meanwhile
    const data = addPage(state.data[id] ?? { id, rows: [] }, w, page)
    setState({ data: { ...state.data, [id]: data }, error: null })
    await dbRun('readwrite', (s) => s.put(data)).catch(() => {})
    return true
  } catch (e) {
    // the token's minute was used elsewhere: the next try comes in a minute
    if (limited(e)) return true
    if (!getBanks().settings) return false // signed out: the settings ask for the password
    setState({ error: `Операции Mono: ${text(e)}` })
    return false
  }
}

/* ---------- what the UI calls ---------- */

/** Connects Monobank on this device, with a new token or the one the Worker has; returns what went wrong, or null. */
export async function connectMono(token?: string): Promise<string | null> {
  if (state.busy) return 'Mono сейчас обновляется: попробуй через минуту'
  if (!(await loadInfo(token))) return state.error
  schedule()
  return null
}

export async function refreshMono() {
  if (!state.busy) await loadInfo()
  schedule()
}

export async function disconnectMono() {
  if (timer) clearTimeout(timer)
  timer = null
  write(STATE_KEY, null)
  setState({ saved: null, data: {}, left: 0, error: null })
  await dbRun('readwrite', (s) => s.clear()).catch(() => {})
}

/** the stored operations are read: before that nothing may be written over them */
let started = false
let starting = false
export async function initMono() {
  if (starting) return
  starting = true
  const stored = await dbRun<MonoData[]>('readonly', (s) => s.getAll()).catch(() => [])
  setState({ data: Object.fromEntries(stored.map((d) => [d.id, d])) })
  started = true
  const wake = async () => {
    if (document.visibilityState !== 'visible' || !state.saved || !getBanks().settings) return
    if (!state.busy && Date.now() - state.saved.at > INFO_GAP) await loadInfo()
    schedule()
  }
  document.addEventListener('visibilitychange', wake)
  // signed in again: go on where it stopped
  let signedIn = !!getBanks().settings
  subscribeBanks(() => {
    const now = !!getBanks().settings
    const back = now && !signedIn
    signedIn = now
    if (!back) return
    setState({ error: null })
    void wake()
  })
  await wake()
}
