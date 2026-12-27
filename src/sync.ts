import { useSyncExternalStore } from 'react'
import { sortedYears } from './calc'
import { getData, isEmpty, normalize, replaceData, setVersionFloor, stampVersion, subscribe } from './store'
import type { AppData } from './types'

/*
 * Keeps devices in step through one encrypted file in a private GitHub repo.
 *
 * The file holds the whole AppData, encrypted with AES-GCM under a key derived
 * from the user's password, so GitHub only ever sees ciphertext.  Each device
 * remembers `base`: the change time of the version it last synced.  Then:
 *   only this device changed  -> upload;   only the other one changed -> download;
 *   both changed              -> ask the user which version to keep.
 * Uploads send the file's sha, so a concurrent upload from another device is
 * rejected by GitHub instead of being silently overwritten.
 */

const CONFIG_KEY = 'nalogi-sync-v1'
const META_KEY = 'nalogi-sync-meta-v1'
const FILE = 'nalogi.enc.json'
const ITERATIONS = 250_000

export interface SyncConfig {
  repo: string // "owner/name"
  token: string
  password: string
}

interface Meta {
  /** updatedAt of the version both sides agreed on at the last sync */
  base?: number
  at?: number
}

interface Envelope {
  app: 'nalogi-sync'
  v: 1
  updatedAt: number
  salt: string
  iv: string
  data: string
}

export type SyncState =
  | { kind: 'off' }
  | { kind: 'idle'; at?: number }
  | { kind: 'syncing' }
  | { kind: 'offline' }
  | { kind: 'error'; message: string }
  | { kind: 'conflict'; localAt: number; remoteAt: number; remote: AppData; sha: string }

/* ---------- local settings ---------- */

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
    /* storage unavailable: sync simply won't remember its state */
  }
}

export const getConfig = () => read<SyncConfig>(CONFIG_KEY)
const getMeta = () => read<Meta>(META_KEY) ?? {}
const setMeta = (m: Meta) => write(META_KEY, m)
setVersionFloor(() => getMeta().base ?? 0)

/* ---------- status for the UI ---------- */

let state: SyncState = getConfig() ? { kind: 'idle', at: getMeta().at } : { kind: 'off' }
const listeners = new Set<() => void>()
function setState(s: SyncState) {
  state = s
  listeners.forEach((l) => l())
}
export function useSync(): SyncState {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l)
      return () => listeners.delete(l)
    },
    () => state,
  )
}

/* ---------- encryption ---------- */

const b64 = (buf: ArrayBuffer | Uint8Array) => {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf)
  let s = ''
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(s)
}
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0))

const keyCache = new Map<string, CryptoKey>()
async function deriveKey(password: string, salt: Uint8Array) {
  const id = `${password}\u0000${b64(salt)}`
  const cached = keyCache.get(id)
  if (cached) return cached
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey'])
  const key = await crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations: ITERATIONS, hash: 'SHA-256' },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  )
  keyCache.set(id, key)
  return key
}

export async function encrypt(data: AppData, password: string, salt?: Uint8Array): Promise<Envelope> {
  const s = salt ?? crypto.getRandomValues(new Uint8Array(16))
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const key = await deriveKey(password, s)
  const plain = new TextEncoder().encode(JSON.stringify(data))
  const cipher = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plain)
  return { app: 'nalogi-sync', v: 1, updatedAt: data.updatedAt ?? 0, salt: b64(s), iv: b64(iv), data: b64(cipher) }
}

export async function decrypt(env: Envelope, password: string): Promise<AppData> {
  const key = await deriveKey(password, unb64(env.salt))
  let plain: ArrayBuffer
  try {
    plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(env.iv) }, key, unb64(env.data))
  } catch {
    throw new SyncError('Неверный пароль шифрования — он должен совпадать на всех устройствах')
  }
  return normalize(JSON.parse(new TextDecoder().decode(plain)))
}

/* ---------- GitHub ---------- */

class SyncError extends Error {}

function api(cfg: SyncConfig, path: string, init: RequestInit = {}) {
  return fetch(`https://api.github.com/repos/${cfg.repo}${path}`, {
    ...init,
    cache: 'no-store',
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${cfg.token}`,
      'X-GitHub-Api-Version': '2022-11-28',
      ...(init.body ? { 'Content-Type': 'application/json' } : {}),
    },
  })
}

function explain(status: number): SyncError {
  if (status === 401) return new SyncError('GitHub не принял токен — возможно, он истёк. Создай новый и подключи заново.')
  if (status === 403) return new SyncError('У токена нет прав на запись в репозиторий (нужно Contents: Read and write).')
  if (status === 404) return new SyncError('Репозиторий не найден, или у токена нет к нему доступа.')
  return new SyncError(`GitHub ответил ошибкой ${status}`)
}

async function checkRepo(cfg: SyncConfig) {
  const res = await api(cfg, '')
  if (!res.ok) throw explain(res.status)
  const repo = await res.json()
  if (!repo.private) throw new SyncError('Этот репозиторий публичный — данные туда класть нельзя. Нужен приватный.')
}

async function fetchRemote(cfg: SyncConfig): Promise<{ env: Envelope; sha: string } | null> {
  const res = await api(cfg, `/contents/${FILE}`)
  if (res.status === 404) {
    // either no file yet or no access at all — tell them apart
    await checkRepo(cfg)
    return null
  }
  if (!res.ok) throw explain(res.status)
  const body = await res.json()
  const env = JSON.parse(atob(String(body.content).replace(/\s/g, ''))) as Envelope
  if (env.app !== 'nalogi-sync') throw new SyncError(`В репозитории лежит чужой файл ${FILE}`)
  return { env, sha: body.sha }
}

/** Uploads; returns the new sha, or null when someone else uploaded first. */
async function upload(cfg: SyncConfig, data: AppData, sha: string | undefined, salt?: string): Promise<string | null> {
  const env = await encrypt(data, cfg.password, salt ? unb64(salt) : undefined)
  const res = await api(cfg, `/contents/${FILE}`, {
    method: 'PUT',
    body: JSON.stringify({
      message: `sync ${new Date(env.updatedAt || Date.now()).toISOString()}`,
      content: btoa(JSON.stringify(env)),
      ...(sha ? { sha } : {}),
    }),
  })
  if (res.status === 409 || res.status === 422) return null
  if (!res.ok) throw explain(res.status)
  return (await res.json()).content.sha
}

/* ---------- the sync itself ---------- */

/** What a person sees in the data: ids, rates and timestamps don't count. */
function fingerprint(d: AppData) {
  const sorted = (x: Record<string, string> = {}) => Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1))
  return JSON.stringify({
    years: sortedYears(d).map((y) => ({
      ...y,
      months: y.months.map((m) => ({ usd: m.usd, entries: m.entries.map((e) => [e.amount, e.note ?? '']) })),
    })),
    accounts: d.accounts.map((a) => [a.name, a.currency, a.balance, a.kind ?? 'bank']),
    spending: [sorted(d.spending?.ops), sorted(d.spending?.merchants)],
  })
}

/** Take the other device's data, but keep exchange rates if ours are fresher. */
function adopt(remote: AppData) {
  const local = getData()
  const rates = local.rates && (!remote.rates || local.rates.fetchedAt > remote.rates.fetchedAt) ? local.rates : remote.rates
  replaceData({ ...remote, rates })
}

let running: Promise<void> | null = null
let again = false

export function syncNow(): Promise<void> {
  if (running) {
    again = true
    return running
  }
  running = (async () => {
    try {
      do {
        again = false
        await syncOnce()
      } while (again)
    } finally {
      running = null
    }
  })()
  return running
}

async function syncOnce(retries = 2): Promise<void> {
  const cfg = getConfig()
  if (!cfg) return setState({ kind: 'off' })
  if (state.kind === 'conflict') return // waits for the user's choice
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return setState({ kind: 'offline' })
  setState({ kind: 'syncing' })
  try {
    const meta = getMeta()
    const remote = await fetchRemote(cfg)
    // data saved before versions existed gets one now, so it is never confused with "version 0"
    const local = isEmpty(getData()) ? getData() : stampVersion()
    const localAt = local.updatedAt ?? 0
    const done = (base: number) => {
      const at = Date.now()
      setMeta({ base, at })
      setState({ kind: 'idle', at })
    }

    if (!remote) {
      // nobody has uploaded yet; an empty device has nothing to share
      if (isEmpty(local)) return setState({ kind: 'idle' })
      const sha = await upload(cfg, local, undefined)
      if (sha == null) return retries ? syncOnce(retries - 1) : setState({ kind: 'error', message: 'Не удалось записать файл' })
      return done(localAt)
    }

    const remoteAt = remote.env.updatedAt
    const remoteData = await decrypt(remote.env, cfg.password)

    // a device with no data of its own always takes what the others have
    if (isEmpty(local)) {
      if (!isEmpty(remoteData)) {
        setMeta({ base: remoteAt })
        adopt(remoteData)
      }
      return done(remoteAt)
    }

    let localChanged: boolean
    let remoteChanged: boolean
    if (meta.base == null) {
      // first sync on this device: versions made apart can't be compared, the content can
      localChanged = remoteChanged = fingerprint(local) !== fingerprint(remoteData)
    } else {
      localChanged = localAt > meta.base
      remoteChanged = remoteAt > meta.base
    }

    if (localChanged && remoteChanged) {
      return setState({ kind: 'conflict', localAt, remoteAt, remote: remoteData, sha: remote.sha })
    }
    if (remoteChanged) {
      setMeta({ base: remoteAt }) // first, so the replaced data isn't taken for a new local edit
      adopt(remoteData)
      return done(remoteAt)
    }
    if (localChanged) {
      const sha = await upload(cfg, local, remote.sha, remote.env.salt)
      if (sha == null) return retries ? syncOnce(retries - 1) : setState({ kind: 'error', message: 'Файл одновременно меняется с другого устройства — попробуй ещё раз' })
      return done(localAt)
    }
    done(meta.base ?? remoteAt)
  } catch (e: any) {
    if (e instanceof SyncError) setState({ kind: 'error', message: e.message })
    else if (e instanceof TypeError && /fetch|load failed|network/i.test(e.message)) setState({ kind: 'offline' })
    else setState({ kind: 'error', message: e?.message ?? String(e) })
  }
}

/** The user's answer to a conflict. */
export async function resolveConflict(keep: 'local' | 'remote') {
  if (state.kind !== 'conflict') return
  const { remote, remoteAt, sha } = state
  const cfg = getConfig()
  if (!cfg) return
  if (keep === 'remote') {
    setMeta({ base: remoteAt, at: Date.now() })
    adopt(remote)
    setState({ kind: 'idle', at: Date.now() })
    return
  }
  setState({ kind: 'syncing' })
  try {
    const local = getData()
    const newSha = await upload(cfg, local, sha)
    if (newSha == null) {
      setMeta({ ...getMeta(), base: undefined })
      return syncNow() // the other device uploaded again meanwhile: look once more
    }
    setMeta({ base: local.updatedAt ?? 0, at: Date.now() })
    setState({ kind: 'idle', at: Date.now() })
  } catch (e: any) {
    setState({ kind: 'error', message: e?.message ?? String(e) })
  }
}

/** Saves the settings after checking the repo is reachable and private, then syncs. */
export async function connect(cfg: SyncConfig) {
  const clean = { repo: cfg.repo.trim().replace(/^https:\/\/github\.com\//, '').replace(/\.git$/, ''), token: cfg.token.trim(), password: cfg.password }
  if (!/^[\w.-]+\/[\w.-]+$/.test(clean.repo)) throw new SyncError('Репозиторий в виде owner/name, например ivan/nalogi-data')
  if (clean.password.length < 8) throw new SyncError('Пароль шифрования — минимум 8 символов')
  await checkRepo(clean)
  // a wrong password should fail here, in the form, not later as a sync error
  const remote = await fetchRemote(clean)
  if (remote) await decrypt(remote.env, clean.password)
  write(CONFIG_KEY, clean)
  setMeta({})
  setState({ kind: 'idle' })
  await syncNow()
}

export function disconnect() {
  write(CONFIG_KEY, null)
  write(META_KEY, null)
  setState({ kind: 'off' })
}

/* ---------- when to sync ---------- */

let started = false
/** Sync on start, shortly after every edit, when the app comes back to the screen, once a minute while it's open, and when the network returns. */
export function startAutoSync() {
  if (started) return
  started = true
  let timer: ReturnType<typeof setTimeout>
  let lastSeen = getData().updatedAt
  subscribe(() => {
    const u = getData().updatedAt
    if (u === lastSeen) return
    lastSeen = u
    if (!getConfig() || u == null || u <= (getMeta().base ?? 0)) return
    clearTimeout(timer)
    timer = setTimeout(() => syncNow(), 2000)
  })
  // a window that simply stays open on a computer must still pick up the phone's changes
  let lastAuto = Date.now()
  const auto = () => {
    if (document.visibilityState !== 'visible' || Date.now() - lastAuto < 20_000) return
    lastAuto = Date.now()
    syncNow()
  }
  document.addEventListener('visibilitychange', auto)
  window.addEventListener('focus', auto)
  setInterval(auto, 60_000)
  window.addEventListener('online', () => syncNow())
  syncNow()
}
