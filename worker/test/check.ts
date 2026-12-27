/*
 * Runs the Worker's handler locally against the real Enable Banking, without any
 * bank login: reads the application details and the Polish banks that look like
 * Erste, and checks that the Worker refuses what it must refuse.
 *
 *   npx tsx worker/test/check.ts <path to the .pem named after the app id>
 */
import { readFileSync } from 'node:fs'
import { basename } from 'node:path'
import { randomBytes, webcrypto } from 'node:crypto'
import worker, { LoginLimit } from '../src/index'

const ORIGIN = 'https://pilyha.github.io'

async function main() {
  if (!globalThis.crypto) Object.assign(globalThis, { crypto: webcrypto })
  const keyPath = process.argv[2]
  if (!keyPath) throw new Error('usage: npx tsx worker/test/check.ts <key.pem>')
  const secret = randomBytes(24).toString('hex')
  const kept = new Map<string, unknown>()
  const limit = new LoginLimit({ storage: { get: async (k: string) => kept.get(k) as any, put: async (k: string, v: unknown) => void kept.set(k, v) } })
  const env = {
    EB_APP_ID: basename(keyPath).replace(/[.]pem$/i, ''),
    EB_PRIVATE_KEY: readFileSync(keyPath, 'utf8'),
    APP_SECRET: secret,
    ALLOWED_ORIGINS: `${ORIGIN},http://localhost:5173`,
    APP_PASSWORD: randomBytes(12).toString('hex'),
    LOGIN_LIMIT: { idFromName: () => '', get: () => limit },
  }
  const call = (path: string, init: RequestInit = {}) => worker.fetch(new Request(`https://worker.test${path}`, init), env)
  const auth = { Authorization: `Bearer ${secret}`, Origin: ORIGIN }
  let failed = 0
  const expect = (what: string, ok: boolean, detail = '') => {
    if (!ok) failed++
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${detail ? `: ${detail}` : ''}`)
  }

  const preflight = await call('/info', { method: 'OPTIONS', headers: { Origin: ORIGIN } })
  expect('preflight from the app is allowed', preflight.status === 204 && preflight.headers.get('Access-Control-Allow-Origin') === ORIGIN)

  const foreign = await call('/info', { headers: { ...auth, Origin: 'https://evil.example' } })
  expect('another site is refused', foreign.status === 403, `HTTP ${foreign.status}`)

  const noSecret = await call('/info', { headers: { Origin: ORIGIN } })
  expect('no app secret is refused', noSecret.status === 401, `HTTP ${noSecret.status}`)

  const payment = await call('/payments', { method: 'POST', headers: auth, body: '{}' })
  expect('payments are not passed on', payment.status === 404, `HTTP ${payment.status}`)

  const badId = await call('/accounts/not-an-id/transactions', { headers: auth })
  expect('a malformed account id is not passed on', badId.status === 404, `HTTP ${badId.status}`)

  const res = await call('/info?country=PL', { headers: auth })
  const body = (await res.json()) as { redirect_urls?: string[]; banks?: Array<{ name: string; maximum_consent_validity: number; beta: boolean }> }
  expect('GET /info through Enable Banking', res.status === 200, `HTTP ${res.status}`)
  if (res.status === 200) {
    console.log(`     redirect urls: ${JSON.stringify(body.redirect_urls)}; Polish banks: ${body.banks?.length}`)
    for (const b of body.banks?.filter((x) => /erste/i.test(x.name)) ?? []) {
      console.log(`     ${b.name}: consent up to ${Math.floor(b.maximum_consent_validity / 86400)} days, beta=${b.beta}`)
    }
  } else {
    console.log(`     ${JSON.stringify(body)}`)
  }

  // the same through the app's own address, signed in with the password
  const here = 'https://worker.test'
  const entered = await call('/api/login', { method: 'POST', headers: { Origin: here }, body: JSON.stringify({ password: env.APP_PASSWORD }) })
  const cookie = (entered.headers.get('Set-Cookie') ?? '').split(';')[0]
  const own = await call('/api/info?country=PL', { headers: { Cookie: cookie } })
  const ownBody = (await own.json()) as typeof body
  expect('GET /api/info after signing in', own.status === 200 && ownBody.banks?.length === body.banks?.length, `HTTP ${own.status}, banks: ${ownBody.banks?.length}`)
  const signedOut = await call('/api/info?country=PL')
  expect('GET /api/info without signing in is refused', signedOut.status === 401, `HTTP ${signedOut.status}`)

  // --auth: also start (and then abandon) a bank authorisation; nobody logs in
  const erste = body.banks?.find((b) => /erste/i.test(b.name))
  if (process.argv.includes('--auth') && erste && body.redirect_urls?.length) {
    const validUntil = new Date(Date.now() + 86400000).toISOString()
    const authRes = await call('/auth', {
      method: 'POST',
      headers: { ...auth, 'Content-Type': 'application/json' },
      body: JSON.stringify({ bank: { name: erste.name, country: 'PL' }, redirect_url: body.redirect_urls[0], state: 'check', valid_until: validUntil }),
    })
    const started = (await authRes.json()) as { url?: string; authorization_id?: string; error?: string; message?: string }
    expect('POST /auth returns a bank login link', authRes.status === 200 && !!started.url, started.url ? `link to ${new URL(started.url).host}` : `HTTP ${authRes.status} ${started.error ?? ''} ${started.message ?? ''}`)
  }
  if (failed) process.exit(1)
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e)
  process.exit(1)
})
