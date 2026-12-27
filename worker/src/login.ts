/*
 * Signing in to the app that this Worker serves.
 *
 * The password (secret APP_PASSWORD) is checked here, and the browser gets a signed
 * cookie that its scripts can't read.  Changing APP_PASSWORD or APP_SECRET signs
 * every device out.  Wrong guesses are counted in one Durable Object, so the limit
 * is exact wherever the requests come from.
 */
import { appSecret, type KeysEnv } from './keys'

const COOKIE = '__Host-nalogi'
const DAY = 86400
const SIGNED_IN_FOR = 180 * DAY
const RENEW_BELOW = 120 * DAY
export const MIN_PASSWORD = 12

const WINDOW = 15 * 60_000
const PER_ADDRESS = 5
const OVERALL = 40

export interface LoginEnv extends KeysEnv {
  LOGIN_LIMIT?: { idFromName(name: string): unknown; get(id: any): { fetch(url: string): Promise<Response> } }
}

interface Attempts {
  since: number
  all: number
  by: Record<string, number>
}

/** Counts sign-in attempts. `/take?ip=` uses one up, `/clear?ip=` forgives an address after a success. */
export class LoginLimit {
  constructor(private readonly state: { storage: { get<T>(key: string): Promise<T | undefined>; put(key: string, value: unknown): Promise<void> } }) {}

  async fetch(input: Request | string): Promise<Response> {
    const url = new URL(typeof input === 'string' ? input : input.url)
    const ip = url.searchParams.get('ip') ?? ''
    const now = Date.now()
    let a = await this.state.storage.get<Attempts>('attempts')
    if (!a || now - a.since > WINDOW) a = { since: now, all: 0, by: {} }
    if (url.pathname === '/clear') delete a.by[ip]
    else {
      if (a.all >= OVERALL || (a.by[ip] ?? 0) >= PER_ADDRESS) return new Response('no', { status: 429 })
      a.all++
      a.by[ip] = (a.by[ip] ?? 0) + 1
    }
    await this.state.storage.put('attempts', a)
    return new Response('ok')
  }
}

async function sign(env: LoginEnv, secret: string, expires: number): Promise<string> {
  const text = new TextEncoder()
  const key = await crypto.subtle.importKey('raw', text.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const mac = await crypto.subtle.sign('HMAC', key, text.encode(`session ${expires} ${env.APP_PASSWORD}`))
  return [...new Uint8Array(mac)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

export function sameText(given: string, expected: string): boolean {
  const a = new TextEncoder().encode(given)
  const b = new TextEncoder().encode(expected)
  let diff = a.length ^ b.length
  for (let i = 0; i < Math.max(a.length, b.length); i++) diff |= (a[i] ?? 0) ^ (b[i] ?? 0)
  return diff === 0
}

const passwordSet = (env: LoginEnv) => (env.APP_PASSWORD ?? '').length >= MIN_PASSWORD
const nowSec = () => Math.floor(Date.now() / 1000)
const cookie = (value: string, age: number) => `${COOKIE}=${value}; Path=/; Max-Age=${age}; HttpOnly; Secure; SameSite=Strict`

/** When the request's cookie runs out, unix seconds; null when it isn't signed in. */
export async function signedInUntil(request: Request, env: LoginEnv): Promise<number | null> {
  if (!passwordSet(env)) return null
  const value = (request.headers.get('Cookie') ?? '').split(/; */).find((c) => c.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1)
  const m = /^([0-9]{10})[.]([0-9a-f]{64})$/.exec(value ?? '')
  if (!m || Number(m[1]) <= nowSec()) return null
  const secret = await appSecret(env)
  return secret && sameText(m[2], await sign(env, secret, Number(m[1]))) ? Number(m[1]) : null
}

const answer = (status: number, body: unknown, setCookie?: string) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...(setCookie ? { 'Set-Cookie': setCookie } : {}) },
  })

async function newCookie(env: LoginEnv, secret: string): Promise<string> {
  const expires = nowSec() + SIGNED_IN_FOR
  return cookie(`${expires}.${await sign(env, secret, expires)}`, SIGNED_IN_FOR)
}

/** Answers /me, /login and /logout for the app served from this same address; null for any other path. */
export async function login(request: Request, path: string, env: LoginEnv): Promise<Response | null> {
  if (path === '/me' && request.method === 'GET') {
    const until = await signedInUntil(request, env)
    const renew = until !== null && until - nowSec() < RENEW_BELOW
    return answer(200, { app: 'nalogi', signedIn: until !== null }, renew ? await newCookie(env, (await appSecret(env))!) : undefined)
  }
  if (request.method !== 'POST' || (path !== '/login' && path !== '/logout')) return null
  if (request.headers.get('Origin') !== new URL(request.url).origin) return answer(403, { error: 'ORIGIN_NOT_ALLOWED' })
  if (path === '/logout') return answer(200, { signedIn: false }, cookie('', 0))

  const secret = passwordSet(env) && env.LOGIN_LIMIT ? await appSecret(env) : null
  if (!secret || !env.LOGIN_LIMIT) return answer(500, { error: 'PASSWORD_NOT_SET', message: 'APP_PASSWORD is not set' })
  const body = (await request.json().catch(() => null)) as { password?: unknown } | null
  const limit = env.LOGIN_LIMIT.get(env.LOGIN_LIMIT.idFromName('login'))
  const ip = encodeURIComponent(request.headers.get('CF-Connecting-IP') ?? 'local')
  if (!(await limit.fetch(`https://limit/take?ip=${ip}`)).ok) return answer(429, { error: 'TOO_MANY_ATTEMPTS' })
  if (typeof body?.password !== 'string' || !sameText(body.password, env.APP_PASSWORD!)) return answer(401, { error: 'WRONG_PASSWORD' })
  await limit.fetch(`https://limit/clear?ip=${ip}`)
  return answer(200, { signedIn: true }, await newCookie(env, secret))
}
