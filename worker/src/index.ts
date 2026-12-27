/*
 * nalogi-banks: a small proxy between the app and Enable Banking.
 *
 * Enable Banking does not answer browser requests (no CORS) and the application's
 * private key must not live in the page, so the app calls this Worker instead.
 * The Worker holds the key, signs each request and passes on only what the app
 * needs to read accounts: no payments, nothing else.  Monobank's personal token
 * is kept here too (src/mono.ts), so no device has to store it.  The bank keys
 * are typed into the app (src/keys.ts) or set as secrets.
 *
 * The Worker also serves the app itself (../dist): there the user signs in with
 * APP_PASSWORD (src/login.ts) and calls go to /api/...  An app opened elsewhere
 * sends APP_SECRET as "Authorization: Bearer <secret>" instead.
 */
import { ebFetch, type EbCredentials } from './eb'
import { ersteKey, keys, monoToken } from './keys'
import { login, sameText, signedInUntil, type LoginEnv } from './login'
import { mono } from './mono'

export { KeyStore } from './keys'
export { LoginLimit } from './login'

interface Env extends LoginEnv {
  ALLOWED_ORIGINS?: string
}

interface Bank {
  name: string
  country: string
  maximum_consent_validity: number
  beta?: boolean
}

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const TRANSACTION_QUERY = ['date_from', 'date_to', 'continuation_key', 'strategy', 'transaction_status']

const splitList = (s?: string) => (s ?? '').split(',').map((x) => x.trim()).filter(Boolean)

function corsHeaders(origin: string | null, env: Env): Record<string, string> {
  if (!origin || !splitList(env.ALLOWED_ORIGINS).includes(origin)) return {}
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  }
}

function json(status: number, body: unknown, headers: Record<string, string>): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } })
}

async function relay(res: Response, headers: Record<string, string>): Promise<Response> {
  const text = await res.text()
  return new Response(text || '{}', { status: res.status, headers: { 'Content-Type': 'application/json', ...headers } })
}

const sameSecret = (given: string, expected: string) => expected.length >= 16 && sameText(given, expected)

async function readBody<T>(request: Request): Promise<T | null> {
  try {
    return (await request.json()) as T
  } catch {
    return null
  }
}

async function info(creds: EbCredentials, country: string, headers: Record<string, string>): Promise<Response> {
  const query = new URLSearchParams({ country, psu_type: 'personal' })
  const [appRes, banksRes] = await Promise.all([ebFetch(creds, 'GET', '/application'), ebFetch(creds, 'GET', '/aspsps', { query })])
  if (!appRes.ok) return relay(appRes, headers)
  if (!banksRes.ok) return relay(banksRes, headers)
  const app = (await appRes.json()) as { redirect_urls?: string[] }
  const banks = (await banksRes.json()) as { aspsps?: Bank[] }
  return json(200, {
    redirect_urls: app.redirect_urls ?? [],
    banks: (banks.aspsps ?? []).map((b) => ({ name: b.name, country: b.country, maximum_consent_validity: b.maximum_consent_validity, beta: !!b.beta })),
  }, headers)
}

async function route(request: Request, path: string, creds: EbCredentials, headers: Record<string, string>): Promise<Response> {
  const url = new URL(request.url)
  const parts = path.split('/').filter(Boolean)
  const method = request.method

  if (method === 'GET' && path === '/info') {
    return info(creds, url.searchParams.get('country') ?? 'PL', headers)
  }

  if (method === 'POST' && path === '/auth') {
    const body = await readBody<{ bank?: { name?: string; country?: string }; redirect_url?: string; state?: string; valid_until?: string }>(request)
    if (!body?.bank?.name || !body.bank.country || !body.redirect_url || !body.state || !body.valid_until) {
      return json(400, { error: 'BAD_REQUEST', message: 'bank, redirect_url, state and valid_until are required' }, headers)
    }
    return relay(await ebFetch(creds, 'POST', '/auth', {
      body: {
        access: { valid_until: body.valid_until },
        aspsp: { name: body.bank.name, country: body.bank.country },
        state: body.state,
        redirect_url: body.redirect_url,
        psu_type: 'personal',
      },
    }), headers)
  }

  if (method === 'POST' && path === '/sessions') {
    const body = await readBody<{ code?: string }>(request)
    if (!body?.code) return json(400, { error: 'BAD_REQUEST', message: 'code is required' }, headers)
    return relay(await ebFetch(creds, 'POST', '/sessions', { body: { code: body.code } }), headers)
  }

  if (method === 'GET' && parts[0] === 'sessions' && parts.length === 2 && ID.test(parts[1])) {
    return relay(await ebFetch(creds, 'GET', `/sessions/${parts[1]}`), headers)
  }

  if (method === 'GET' && parts[0] === 'accounts' && parts.length === 3 && ID.test(parts[1])) {
    if (parts[2] === 'balances') return relay(await ebFetch(creds, 'GET', `/accounts/${parts[1]}/balances`, { psu: customer(request) }), headers)
    if (parts[2] === 'transactions') {
      const query = new URLSearchParams()
      for (const key of TRANSACTION_QUERY) {
        const value = url.searchParams.get(key)
        if (value) query.set(key, value)
      }
      return relay(await ebFetch(creds, 'GET', `/accounts/${parts[1]}/transactions`, { query, psu: customer(request) }), headers)
    }
  }

  return json(404, { error: 'NOT_FOUND' }, headers)
}

/**
 * Tells the bank that its customer is there: the app asks only while it is open.
 * Without this a bank treats the request as a background one, about 4 a day.
 */
function customer(request: Request): Record<string, string> {
  const ip = request.headers.get('CF-Connecting-IP')
  const agent = request.headers.get('User-Agent')
  return ip && agent ? { 'Psu-Ip-Address': ip, 'Psu-User-Agent': agent } : {}
}

/** Answers an allowed request. */
async function answer(request: Request, path: string, env: Env, headers: Record<string, string>): Promise<Response> {
  if (path.startsWith('/mono/')) {
    try {
      const answer = await mono(request.method, path, await monoToken(env), env.MONO_API)
      return answer ? json(answer.status, answer.body, headers) : json(404, { error: 'NOT_FOUND' }, headers)
    } catch (e) {
      return json(502, { error: 'WORKER_ERROR', message: e instanceof Error ? e.message : String(e) }, headers)
    }
  }
  try {
    const creds = await ersteKey(env)
    if (!creds) return json(500, { error: 'NOT_CONFIGURED', message: 'no Enable Banking key' }, headers)
    return await route(request, path, creds, headers)
  } catch (e) {
    return json(502, { error: 'WORKER_ERROR', message: e instanceof Error ? e.message : String(e) }, headers)
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url)
    const origin = request.headers.get('Origin')
    if (url.pathname.startsWith('/api/')) {
      // the app served from this address: a cookie, and no other site may call
      if (origin && origin !== url.origin) return json(403, { error: 'ORIGIN_NOT_ALLOWED' }, {})
      const path = url.pathname.slice('/api'.length)
      const own = await login(request, path, env)
      if (own) return own
      if (request.method !== 'GET' && origin !== url.origin) return json(403, { error: 'ORIGIN_NOT_ALLOWED' }, {})
      if ((await signedInUntil(request, env)) === null) return json(401, { error: 'SIGNED_OUT' }, {})
      const headers = { 'Cache-Control': 'no-store' }
      if (path === '/keys' || path.startsWith('/keys/')) {
        const kept = await keys(request.method, path, request.method === 'POST' ? await readBody(request) : null, env).catch(() => null)
        return kept ? json(kept.status, kept.body, headers) : json(502, { error: 'WORKER_ERROR' }, headers)
      }
      return answer(request, path, env, headers)
    }
    const headers = corsHeaders(origin, env)
    const allowedOrigin = 'Access-Control-Allow-Origin' in headers
    if (request.method === 'OPTIONS') return new Response(null, { status: allowedOrigin ? 204 : 403, headers })
    if (origin && !allowedOrigin) return json(403, { error: 'ORIGIN_NOT_ALLOWED' }, headers)

    const given = (request.headers.get('Authorization') ?? '').replace(/^Bearer /, '')
    if (!sameSecret(given, env.APP_SECRET ?? '')) return json(401, { error: 'BAD_APP_SECRET', message: 'wrong app secret' }, headers)
    return answer(request, url.pathname, env, headers)
  },
}
