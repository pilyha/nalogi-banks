import { useSyncExternalStore } from 'react'

/*
 * Erste Bank Polska through Enable Banking, by way of our Cloudflare Worker
 * (worker/), which holds the Enable Banking key and normally serves this app too.
 * Everything here stays on this device: the bank session in localStorage,
 * the operations in IndexedDB (full history can outgrow localStorage).
 *
 * Operations are stored as the bank sent them; the view the app shows is built
 * when reading, so a mapping fix never needs the bank again.
 */

const SETTINGS_KEY = 'nalogi-banks-v1'
const SESSION_KEY = 'nalogi-erste-session-v1'
const PENDING_KEY = 'nalogi-erste-pending-v1'
const COUNTRY = 'PL'
const BANK_PATTERN = /erste/i
/** banks allow about 4 background fetches a day per account */
const AUTO_REFRESH_GAP = 6 * 3600_000
/** what banks give without a new login, and what is asked for when the whole history fails */
const RECENT_DAYS = 89
/** re-read this many days before the newest stored operation: late bookings */
const OVERLAP_DAYS = 10
const BALANCE_ORDER = ['ITAV', 'CLAV', 'XPCD', 'ITBD', 'CLBD', 'OPAV', 'OPBD']

export interface BankSettings {
  workerUrl: string
  secret: string
  /** another bank than Erste Bank Polska, e.g. Enable Banking's sandbox "Mock ASPSP" */
  bank?: { name: string; country: string }
}

export interface ErsteAccount {
  uid: string
  hash: string
  iban: string | null
  currency: string
  product: string | null
}

export interface ErsteSession {
  id: string
  bank: string
  validUntil: string
  createdAt: number
  accounts: ErsteAccount[]
}

interface Pending {
  state: string
  redirect: string
  bank: string
  /** the bank login page, to open again if the first tab was closed */
  url: string
  createdAt: number
}

/** An operation as Enable Banking returns it (only the fields we read are typed). */
export interface RawTx {
  entry_reference?: string
  transaction_id?: string
  transaction_amount?: { amount?: string; currency?: string }
  credit_debit_indicator?: 'CRDT' | 'DBIT'
  status?: string
  booking_date?: string
  value_date?: string
  transaction_date?: string
  creditor?: { name?: string }
  debtor?: { name?: string }
  creditor_account?: { iban?: string; other?: { identification?: string } }
  debtor_account?: { iban?: string; other?: { identification?: string } }
  remittance_information?: string[]
  merchant_category_code?: string
  bank_transaction_code?: { description?: string }
}

export interface StoredTx {
  key: string
  raw: RawTx
}

/** What the app shows for one operation, built from a StoredTx. */
export interface BankTx {
  key: string
  date: string
  amount: number
  currency: string
  booked: boolean
  party: string | null
  partyAccount: string | null
  own: boolean
  text: string
  mcc: string | null
}

export interface Balance {
  amount: number
  currency: string
  type: string
  at: string | null
}

export interface AccountData {
  hash: string
  booked: StoredTx[]
  pending: StoredTx[]
  balance?: Balance
  /** when the balance was read */
  balanceAt?: number
  /** last complete fetch of operations */
  fetchedAt?: number
  /** last attempt, successful or not: the bank counts both */
  attemptedAt?: number
  /** a full-history fetch ran to its last page; until then every fetch asks for the longest period */
  historyComplete?: boolean
  /** the whole history failed, so only the recent days were read */
  recentOnly?: boolean
}

export interface BanksState {
  /** the page is served by our Worker: banks need only a sign-in */
  hosted: boolean
  settings: BankSettings | null
  session: ErsteSession | null
  pending: Pending | null
  data: Record<string, AccountData>
  busy: 'login' | 'refresh' | null
  error: string | null
  warning: string | null
}

/* ---------- localStorage ---------- */

const read = <T,>(key: string): T | null => {
  try {
    const s = localStorage.getItem(key)
    return s ? (JSON.parse(s) as T) : null
  } catch {
    return null
  }
}
const write = (key: string, v: unknown) => {
  try {
    if (v == null) localStorage.removeItem(key)
    else localStorage.setItem(key, JSON.stringify(v))
  } catch {
    /* storage unavailable: settings live until the page closes */
  }
}

/* ---------- IndexedDB ---------- */

const DB_NAME = 'nalogi-banks'
const DB_STORE = 'accounts'
let dbPromise: Promise<IDBDatabase> | null = null

function openDb(): Promise<IDBDatabase> {
  dbPromise ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1)
    req.onupgradeneeded = () => req.result.createObjectStore(DB_STORE, { keyPath: 'hash' })
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
  return dbPromise
}

async function dbRequest<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openDb()
  return new Promise<T>((resolve, reject) => {
    const req = run(db.transaction(DB_STORE, mode).objectStore(DB_STORE))
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

/* ---------- state ---------- */

let state: BanksState = {
  hosted: false,
  settings: read<BankSettings>(SETTINGS_KEY),
  session: read<ErsteSession>(SESSION_KEY),
  pending: read<Pending>(PENDING_KEY),
  data: {},
  busy: null,
  error: null,
  warning: null,
}
const listeners = new Set<() => void>()

function setState(patch: Partial<BanksState>) {
  state = { ...state, ...patch }
  listeners.forEach((l) => l())
}

export const subscribeBanks = (l: () => void) => {
  listeners.add(l)
  return () => listeners.delete(l)
}

export const getBanks = () => state
export const useBanks = () => useSyncExternalStore(subscribeBanks, () => state)

async function saveAccount(data: AccountData) {
  setState({ data: { ...state.data, [data.hash]: data } })
  try {
    await dbRequest('readwrite', (s) => s.put(data))
  } catch {
    // the copy in memory stays; only the next launch would miss it
    setState({ warning: 'Не удалось сохранить операции на устройстве: после перезапуска их придётся скачать снова' })
  }
}

/* ---------- Worker calls ---------- */

export class BankError extends Error {
  constructor(readonly status: number, readonly code: string | undefined, message: string) {
    super(message)
  }
}

function explain(status: number, code: string | undefined, message: string | undefined): string {
  if (code === 'SIGNED_OUT') return 'Вход закончился: введи пароль в настройках, в разделе «Банки»'
  if (code === 'BAD_APP_SECRET') return 'Worker не принял секрет этого устройства'
  if (code === 'ORIGIN_NOT_ALLOWED') return 'Worker не пускает этот адрес приложения (ALLOWED_ORIGINS в wrangler.toml)'
  if (code === 'NOT_CONFIGURED') return 'Ключ Erste не задан: добавь его в настройках, в разделе «Банки»'
  if (code === 'MONO_NOT_CONFIGURED') return 'Токен Mono не задан: добавь его в настройках, в разделе «Банки»'
  if (code === 'MONO_BAD_TOKEN') return 'Mono не принял токен: создай новый и вставь его в настройках, в разделе «Банки»'
  if (code === 'MONO_TOKEN_FORMAT') return 'Это не похоже на токен Mono: скопируй его целиком'
  if (code === 'EB_APP_ID_FORMAT') return 'Это не похоже на номер приложения: скопируй его в Enable Banking целиком'
  if (code === 'EB_KEY_FORMAT') return 'Это не файл ключа Enable Banking: нужен .pem, который скачался при создании приложения'
  if (code === 'EB_KEY_REFUSED') return 'Enable Banking не принял ключ: проверь, что файл и номер от одного приложения'
  if (code === 'EB_NOT_ACTIVE') return 'Приложение в Enable Banking ещё не активно: нажми там «Activate by linking accounts» и привяжи счета'
  if (code === 'KEYS_NOT_AVAILABLE') return 'Эта версия Worker не умеет хранить ключи: выложи новую'
  if (code === 'MONO_RATE_LIMIT') return 'Mono отвечает раз в минуту: попробуй чуть позже'
  if (code === 'NOT_FOUND') return 'Worker не знает этот запрос: выложи его новую версию'
  if (code === 'ASPSP_RATE_LIMIT_EXCEEDED' || status === 429) return 'Банк ограничил число запросов, попробуй часов через 6'
  if (code === 'ASPSP_ERROR') return 'Банк не ответил на запрос, попробуй позже'
  if (code === 'EXPIRED_SESSION' || code === 'REVOKED_SESSION' || code === 'CLOSED_SESSION' || code === 'INVALID_SESSION') {
    return 'Доступ к банку закончился: войди в банк заново'
  }
  return [code, message].filter(Boolean).join(': ') || `Ошибка ${status}`
}

export async function call<T>(path: string, body?: unknown): Promise<T> {
  const settings = state.settings
  if (!settings) throw new Error('Сначала войди в настройках, в разделе «Банки»')
  let res: Response
  try {
    res = await fetch((settings.workerUrl ? settings.workerUrl.replace(/[/]+$/, '') : './api') + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { ...(settings.secret ? { Authorization: `Bearer ${settings.secret}` } : {}), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  } catch {
    throw new Error('Нет связи с сервером: проверь интернет')
  }
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>
  if (!res.ok) {
    const code = typeof data.error === 'string' ? data.error : typeof data.code === 'string' ? data.code : undefined
    const message = typeof data.message === 'string' ? data.message : undefined
    if (code === 'SIGNED_OUT') setSignedIn(false)
    throw new BankError(res.status, code, explain(res.status, code, message))
  }
  return data as T
}

async function run(busy: 'login' | 'refresh', task: () => Promise<void>) {
  if (state.busy) return
  setState({ busy, error: null })
  try {
    await task()
  } catch (e) {
    setState({ error: e instanceof Error ? e.message : String(e) })
  } finally {
    setState({ busy: null })
  }
}

/* ---------- settings ---------- */

/** Served by our Worker, the app calls it at its own address and the browser sends the sign-in cookie. */
const HERE: BankSettings = { workerUrl: '', secret: '' }

/** Learns whether the Worker serves this page and whether this device is signed in. */
async function checkSignIn() {
  try {
    const res = await fetch('./api/me', { cache: 'no-store' })
    const me = (await res.json()) as { app?: string; signedIn?: boolean }
    if (me.app !== 'nalogi') return
    setState({ hosted: true })
    setSignedIn(!!me.signedIn)
  } catch {
    /* another host, or offline: what is saved stays */
  }
}

function setSignedIn(yes: boolean) {
  if (yes === !!state.settings) return
  const settings = yes ? HERE : null
  write(SETTINGS_KEY, settings)
  setState(yes ? { settings, error: null } : { settings })
}

/** Signs in with the app's password; returns what went wrong, or null. */
export async function signIn(password: string): Promise<string | null> {
  try {
    const res = await fetch('./api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password }) })
    if (res.ok) {
      setSignedIn(true)
      return null
    }
    const { error } = (await res.json().catch(() => ({}))) as { error?: string }
    if (error === 'WRONG_PASSWORD') return 'Пароль не подошёл'
    if (error === 'TOO_MANY_ATTEMPTS') return 'Слишком много попыток: подожди 15 минут'
    if (error === 'PASSWORD_NOT_SET') return 'Пароль не задан или короче 12 символов: в Cloudflare открой свой Worker → Settings → Variables and Secrets и поменяй APP_PASSWORD'
    return `Не получилось войти: ошибка ${res.status}`
  } catch {
    return 'Нет связи с сервером: проверь интернет'
  }
}

export async function signOut() {
  await fetch('./api/logout', { method: 'POST' }).catch(() => {})
  setSignedIn(false)
}

export function forgetSettings() {
  write(SETTINGS_KEY, null)
  setState({ settings: null })
}

/* ---------- login ---------- */

interface Info {
  redirect_urls: string[]
  banks: { name: string; country: string; maximum_consent_validity: number; beta: boolean }[]
}

interface SessionResponse {
  session_id: string
  access?: { valid_until?: string }
  aspsp?: { name?: string }
  accounts?: {
    uid: string
    identification_hash: string
    currency: string
    product?: string
    details?: string
    account_id?: { iban?: string }
  }[]
}

/** Where the app is open; Enable Banking sends the browser back here when it knows this address. */
export const appAddress = () => location.origin + location.pathname

/**
 * Starts a bank login.  Returns the bank page to open and whether the bank will
 * send the browser straight back to this app (its address is registered in
 * Enable Banking); otherwise the address the browser lands on has to be pasted.
 */
export async function startLogin(): Promise<{ url: string; returnsHere: boolean } | null> {
  let result: { url: string; returnsHere: boolean } | null = null
  await run('login', async () => {
    const wanted = state.settings?.bank
    const info = await call<Info>(`/info?country=${encodeURIComponent(wanted?.country ?? COUNTRY)}`)
    const bank = wanted ? info.banks.find((b) => b.name === wanted.name) : info.banks.find((b) => BANK_PATTERN.test(b.name))
    if (!bank) throw new Error(`${wanted?.name ?? 'Erste'} нет в списке банков Enable Banking`)
    const here = appAddress()
    const redirect = info.redirect_urls.includes(here) ? here : info.redirect_urls[0]
    if (!redirect) throw new Error('В приложении Enable Banking нет адреса возврата (Redirect URLs)')
    const loginState = crypto.randomUUID()
    const validUntil = new Date(Date.now() + bank.maximum_consent_validity * 1000 - 3600_000).toISOString()
    const started = await call<{ url: string }>('/auth', {
      bank: { name: bank.name, country: bank.country },
      redirect_url: redirect,
      state: loginState,
      valid_until: validUntil,
    })
    const pending: Pending = { state: loginState, redirect, bank: bank.name, url: started.url, createdAt: Date.now() }
    write(PENDING_KEY, pending)
    setState({ pending })
    result = { url: started.url, returnsHere: redirect === here }
  })
  return result
}

export function cancelLogin() {
  write(PENDING_KEY, null)
  setState({ pending: null, error: null })
}

const normIban = (s: string | null | undefined) => (s ? s.replace(/[^A-Za-z0-9]/g, '').toUpperCase() : null)

/** Account number without the country letters: "PL61 1090…" and "61 1090…" (NRB) compare equal. */
export const accountNumberKey = (s: string | null | undefined) => normIban(s)?.replace(/^[A-Z]{2}(?=[0-9]{2})/, '') ?? null

/** Finishes a login from the address the bank sent the browser back to. */
export async function finishLogin(address: string): Promise<void> {
  await run('login', async () => {
    const pending = state.pending
    if (!pending) throw new Error('Сначала нажми «Подключить Erste»')
    let url: URL
    try {
      url = new URL(address.trim())
    } catch {
      throw new Error('Это не адрес страницы: скопируй его целиком из адресной строки')
    }
    const failure = url.searchParams.get('error')
    if (failure) throw new Error(`Банк не подтвердил вход: ${url.searchParams.get('error_description') || failure}`)
    const code = url.searchParams.get('code')
    if (!code) throw new Error('В адресе нет кода: скопируй адрес целиком из адресной строки')
    if (url.searchParams.get('state') !== pending.state) throw new Error('Этот адрес не от последнего входа: начни вход заново')

    const res = await call<SessionResponse>('/sessions', { code })
    const session: ErsteSession = {
      id: res.session_id,
      bank: res.aspsp?.name ?? pending.bank,
      validUntil: res.access?.valid_until ?? '',
      createdAt: Date.now(),
      accounts: (res.accounts ?? []).map((a) => ({
        uid: a.uid,
        hash: a.identification_hash,
        iban: normIban(a.account_id?.iban),
        currency: a.currency,
        product: a.product ?? a.details ?? null,
      })),
    }
    write(SESSION_KEY, session)
    write(PENDING_KEY, null)
    setState({ session, pending: null })
    // the bank opens the full history only for a short while after a login
    await refreshAccounts(session, { full: true })
  })
}

/* ---------- operations ---------- */

interface RawBalance {
  balance_amount?: { amount?: string; currency?: string }
  balance_type?: string
  reference_date?: string
  last_change_date_time?: string
}

function fnv1a(s: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return (h >>> 0).toString(36)
}

function txKey(t: RawTx): string {
  if (t.entry_reference) return `e:${t.entry_reference}`
  if (t.transaction_id) return `t:${t.transaction_id}`
  return `h:${fnv1a(JSON.stringify([t.booking_date, t.value_date, t.transaction_amount, t.credit_debit_indicator, t.remittance_information, t.creditor?.name, t.debtor?.name]))}`
}

const rawDate = (t: RawTx) => t.booking_date ?? t.value_date ?? t.transaction_date ?? ''

function toTx(stored: StoredTx, account: ErsteAccount, ownIbans: Set<string>): BankTx {
  const t = stored.raw
  const out = t.credit_debit_indicator === 'DBIT'
  const party = out ? t.creditor : t.debtor
  const partyId = out ? t.creditor_account : t.debtor_account
  const partyIban = accountNumberKey(partyId?.iban ?? partyId?.other?.identification)
  const value = Math.abs(Number(t.transaction_amount?.amount ?? 0))
  const text = [party?.name, ...(t.remittance_information ?? [])].filter(Boolean).join(' · ').replace(/\s+/g, ' ').trim()
  return {
    key: stored.key,
    date: rawDate(t),
    amount: out ? -value : value,
    currency: t.transaction_amount?.currency ?? account.currency,
    booked: t.status === 'BOOK',
    party: party?.name ?? null,
    partyAccount: partyIban ? partyIban.slice(-4) : null,
    own: !!partyIban && ownIbans.has(partyIban),
    text: text || t.bank_transaction_code?.description || '—',
    mcc: t.merchant_category_code ?? null,
  }
}

function daysBefore(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() - days)
  return d.toISOString().slice(0, 10)
}

function pickBalance(list: RawBalance[]): Balance | undefined {
  const ranked = [...list].sort((a, b) => rank(a.balance_type) - rank(b.balance_type))
  const b = ranked[0]
  if (!b?.balance_amount?.amount) return undefined
  return {
    amount: Number(b.balance_amount.amount),
    currency: b.balance_amount.currency ?? '',
    type: b.balance_type ?? '',
    at: b.last_change_date_time ?? b.reference_date ?? null,
  }
}
const rank = (type?: string) => {
  const i = BALANCE_ORDER.indexOf(type ?? '')
  return i < 0 ? BALANCE_ORDER.length : i
}

const emptyAccount = (hash: string): AccountData => ({ hash, booked: [], pending: [] })

async function fetchTransactions(account: ErsteAccount, full: boolean) {
  let data: AccountData = { ...(state.data[account.hash] ?? emptyAccount(account.hash)) }
  if (full) data.historyComplete = false

  let recentOnly = !!data.historyComplete && data.recentOnly
  let query = new URLSearchParams()
  const newest = data.booked.map((s) => rawDate(s.raw)).filter(Boolean).sort().pop()
  const longest = !data.historyComplete
  const recent = daysBefore(new Date().toISOString().slice(0, 10), RECENT_DAYS)
  if (longest) query.set('strategy', 'longest')
  else query.set('date_from', newest ? daysBefore(newest, OVERLAP_DAYS) : recent)

  const booked = new Map(data.booked.map((s) => [s.key, s]))
  const pending: StoredTx[] = []
  // rows without a bank id get a content key; equal rows in one answer are told apart by order
  const repeats = new Map<string, number>()
  let continuation: string | null = null
  do {
    if (continuation) query.set('continuation_key', continuation)
    const ask = () => call<{ transactions?: RawTx[]; continuation_key?: string | null }>(`/accounts/${account.uid}/transactions?${query}`)
    const page: Awaited<ReturnType<typeof ask>> = await ask().catch((e) => {
      // some accounts can't give the whole history at once: take the recent part
      if (!longest || continuation || !(e instanceof BankError) || e.code !== 'ASPSP_ERROR') throw e
      query = new URLSearchParams({ date_from: recent })
      recentOnly = true
      return ask()
    })
    for (const raw of page.transactions ?? []) {
      const base = txKey(raw)
      const seen = base.startsWith('h:') ? repeats.get(base) ?? 0 : 0
      repeats.set(base, seen + 1)
      const stored = { key: seen ? `${base}#${seen}` : base, raw }
      if (raw.status === 'BOOK') booked.set(stored.key, stored)
      else pending.push(stored)
    }
    // keep every page as it arrives: the bank may refuse the next call
    data = { ...data, booked: [...booked.values()] }
    await saveAccount(data)
    continuation = page.continuation_key ?? null
  } while (continuation)
  await saveAccount({ ...data, pending, fetchedAt: Date.now(), historyComplete: data.historyComplete || longest, recentOnly })
}

async function fetchBalance(account: ErsteAccount) {
  const balances: { balances?: RawBalance[] } = await call(`/accounts/${account.uid}/balances`)
  const data = state.data[account.hash] ?? emptyAccount(account.hash)
  await saveAccount({ ...data, balance: pickBalance(balances.balances ?? []) ?? data.balance, balanceAt: Date.now() })
}

const rateLimited = (e: unknown) => e instanceof BankError && (e.status === 429 || e.code === 'ASPSP_RATE_LIMIT_EXCEEDED')

/** Balance, then operations, account by account; an account the bank has limited is not asked again. */
async function refreshAccounts(session: ErsteSession, { full = false, force = false } = {}) {
  // reason -> what failed, so one reason is told once
  const failed = new Map<string, Set<string>>()
  const due = session.accounts.filter((account) => {
    const d = state.data[account.hash]
    const last = Math.max(d?.attemptedAt ?? 0, d?.fetchedAt ?? 0)
    return full || force || !last || Date.now() - last >= AUTO_REFRESH_GAP
  })
  for (const account of due) {
    await saveAccount({ ...(state.data[account.hash] ?? emptyAccount(account.hash)), attemptedAt: Date.now() })
    for (const task of [() => fetchBalance(account), () => fetchTransactions(account, full)]) {
      try {
        await task()
      } catch (e) {
        const reason = e instanceof Error ? e.message : String(e)
        failed.set(reason, (failed.get(reason) ?? new Set()).add(`·${account.iban?.slice(-4) ?? '????'}`))
        if (!state.settings) throw e // signed out: the rest would fail too
        if (rateLimited(e)) break
      }
    }
  }
  if (failed.size) throw new Error([...failed].map(([reason, names]) => `${[...names].join(', ')}: ${reason}`).join('. '))
}

/** Button "refresh": asks the bank even if the last fetch was recent. */
export async function refreshNow() {
  const session = state.session
  if (session) await run('refresh', () => refreshAccounts(session, { force: true }))
}

export async function disconnectErste() {
  write(SESSION_KEY, null)
  write(PENDING_KEY, null)
  setState({ session: null, pending: null, data: {}, error: null, warning: null })
  try {
    await dbRequest('readwrite', (s) => s.clear())
  } catch {
    /* nothing stored, or storage unavailable */
  }
}

/* ---------- start-up ---------- */

let started = false

/**
 * Called once when the app opens: loads the stored operations, finishes a bank
 * login if the bank has just sent the browser back here, then refreshes accounts
 * whose last fetch is older than a few hours.
 */
export async function initBanks() {
  if (started) return
  started = true
  const checked = checkSignIn()
  try {
    const stored = await dbRequest<AccountData[]>('readonly', (s) => s.getAll())
    setState({ data: Object.fromEntries(stored.map((d) => [d.hash, d])) })
  } catch {
    setState({ warning: 'Хранилище операций недоступно: банк будет скачиваться при каждом запуске' })
  }

  await checked

  const params = new URLSearchParams(location.search)
  if (params.has('code') || params.has('error')) {
    const address = location.href
    if (state.pending) {
      history.replaceState(null, '', appAddress())
      await finishLogin(address)
      return
    }
    setState({ error: 'Вход в банк закончился в другом окне: скопируй адрес этой страницы и вставь его в приложении, в настройках банков' })
    return
  }

  const session = state.session
  if (session && state.settings) await run('refresh', () => refreshAccounts(session))
}

/* ---------- helpers for the UI ---------- */

export const accountLabel = (a: ErsteAccount) => `${a.product ?? 'Счёт'} ·${a.iban ? a.iban.slice(-4) : '????'}`

export function sessionExpired(session: ErsteSession): boolean {
  return !!session.validUntil && Date.parse(session.validUntil) < Date.now()
}

/** Months that have operations, newest first ("YYYY-MM"). */
export function accountMonths(data: AccountData | undefined): string[] {
  const months = [...(data?.booked ?? []), ...(data?.pending ?? [])].map((s) => rawDate(s.raw).slice(0, 7)).filter(Boolean)
  return [...new Set(months)].sort().reverse()
}

/** Every stored operation of the account, those not booked yet included. */
export const accountTxs = (account: ErsteAccount, data: AccountData | undefined, ownIbans: Set<string>): BankTx[] =>
  [...(data?.pending ?? []), ...(data?.booked ?? [])].map((s) => toTx(s, account, ownIbans))

export interface MonthSummary {
  ops: BankTx[]
  spent: number
  income: number
  ownOut: number
  ownIn: number
  pending: number
}

export function monthSummary(session: ErsteSession, account: ErsteAccount, data: AccountData | undefined, month: string): MonthSummary {
  const ownIbans = new Set(session.accounts.map((a) => accountNumberKey(a.iban)).filter((x): x is string => !!x))
  const view = (list: StoredTx[]) => list.map((s) => toTx(s, account, ownIbans)).filter((t) => t.date.startsWith(month))
  const byDate = (a: BankTx, b: BankTx) => b.date.localeCompare(a.date)
  const booked = view(data?.booked ?? []).sort(byDate)
  const pending = view(data?.pending ?? []).sort(byDate)
  const sum = (list: BankTx[]) => list.reduce((s, t) => s + t.amount, 0)
  return {
    ops: [...pending, ...booked],
    spent: -sum(booked.filter((t) => !t.own && t.amount < 0)),
    income: sum(booked.filter((t) => !t.own && t.amount > 0)),
    ownOut: -sum(booked.filter((t) => t.own && t.amount < 0)),
    ownIn: sum(booked.filter((t) => t.own && t.amount > 0)),
    pending: sum(pending),
  }
}
