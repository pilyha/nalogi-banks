// Checks signing in to the app served by the Worker. All values are invented.
// Usage: npx tsx tools/login-test.ts
import { webcrypto } from 'node:crypto'
import worker, { LoginLimit } from '../worker/src/index'

if (!globalThis.crypto) Object.assign(globalThis, { crypto: webcrypto })
let failures = 0
const same = (label: string, got: unknown, want: unknown) => {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${ok ? '' : ` — ${JSON.stringify(got)}, expected ${JSON.stringify(want)}`}`)
}

const HOME = 'https://app.example'
const PASSWORD = 'invented-password-1'
const newLimit = () => {
  const kept = new Map<string, unknown>()
  const one = new LoginLimit({ storage: { get: async (k: string) => structuredClone(kept.get(k)) as any, put: async (k: string, v: unknown) => void kept.set(k, structuredClone(v)) } })
  return { idFromName: () => 'login', get: () => ({ fetch: (u: string) => one.fetch(u) }) }
}
const env = { EB_APP_ID: '', EB_PRIVATE_KEY: '', APP_SECRET: 's'.repeat(24), APP_PASSWORD: PASSWORD, ALLOWED_ORIGINS: 'https://pages.example', LOGIN_LIMIT: newLimit() }
const call = async (path: string, init: RequestInit = {}, e: Partial<typeof env> = {}) => {
  const res = await worker.fetch(new Request(HOME + path, init), { ...env, ...e })
  return { status: res.status, body: (await res.json()) as any, set: res.headers.get('Set-Cookie') ?? '', cors: res.headers.get('Access-Control-Allow-Origin') }
}
const enter = (password: unknown, more: Record<string, string> = {}, e: Partial<typeof env> = {}) =>
  call('/api/login', { method: 'POST', headers: { Origin: HOME, 'CF-Connecting-IP': '192.0.2.1', ...more }, body: JSON.stringify({ password }) }, e)

same('signed out at first', (await call('/api/me')).body, { app: 'nalogi', signedIn: false })
same('banks need a sign-in', [(await call('/api/mono/client-info')).status, (await call('/api/info')).body.error], [401, 'SIGNED_OUT'])
const wrong = await enter('nope')
same('wrong password', [wrong.status, wrong.body.error, wrong.set], [401, 'WRONG_PASSWORD', ''])
const right = await enter(PASSWORD)
same('right password', [right.status, right.body], [200, { signedIn: true }])
same('the cookie is out of reach for scripts and other sites', ['__Host-', 'HttpOnly', 'Secure', 'SameSite=Strict', 'Path=/'].every((x) => right.set.includes(x)), true)
const Cookie = right.set.split(';')[0]

same('signed in with the cookie', (await call('/api/me', { headers: { Cookie } })).body.signedIn, true)
same('a request passes the sign-in', (await call('/api/mono/client-info', { headers: { Cookie } })).body.error, 'MONO_NOT_CONFIGURED')
same('unknown path is JSON', [(await call('/api/x', { headers: { Cookie } }, { EB_APP_ID: 'a', EB_PRIVATE_KEY: 'b' })).body.error], ['NOT_FOUND'])
const [name, value] = [Cookie.split('=')[0], Cookie.split('=')[1]]
const later = `${name}=${Number(value.split('.')[0]) + 1}.${value.split('.')[1]}`
same('a cookie with another end date is refused', (await call('/api/me', { headers: { Cookie: later } })).body.signedIn, false)
same('a new password signs everyone out', (await call('/api/me', { headers: { Cookie } }, { APP_PASSWORD: 'invented-password-2' })).body.signedIn, false)
same('the cookie does not open the old way in', (await call('/mono/client-info', { headers: { Cookie } })).status, 401)
const foreign = await call('/api/mono/client-info', { headers: { Cookie, Origin: 'https://pages.example' } })
same('another site can not use the cookie, even an allowed one', [foreign.status, foreign.cors], [403, null])
same('sign-in needs this address', (await enter(PASSWORD, { Origin: 'https://evil.example' })).status, 403)
same('a POST without an origin is refused', (await call('/api/sessions', { method: 'POST', headers: { Cookie }, body: '{}' })).status, 403)
same('sign-out drops the cookie', (await call('/api/logout', { method: 'POST', headers: { Origin: HOME } })).set.includes('Max-Age=0'), true)

const real = Date.now
Date.now = () => real() + 100 * 86400_000
same('used after 100 days: the cookie is renewed', (await call('/api/me', { headers: { Cookie } })).set.includes('Max-Age=15552000'), true)
Date.now = () => real() + 181 * 86400_000
same('not used for half a year: signed out', (await call('/api/me', { headers: { Cookie } })).body.signedIn, false)
Date.now = real

const limited = { LOGIN_LIMIT: newLimit() }
const tries: number[] = []
for (let i = 0; i < 6; i++) tries.push((await enter('nope', {}, limited)).status)
same('five guesses from one address, then a pause', tries, [401, 401, 401, 401, 401, 429])
same('the right password waits too', (await enter(PASSWORD, {}, limited)).status, 429)
same('another address is not affected', (await enter(PASSWORD, { 'CF-Connecting-IP': '192.0.2.2' }, limited)).status, 200)
Date.now = () => real() + 16 * 60_000
same('after 15 minutes it works again', (await enter(PASSWORD, {}, limited)).status, 200)
Date.now = real
const many = { LOGIN_LIMIT: newLimit() }
let refused = 0
for (let i = 0; i < 60; i++) if ((await enter('nope', { 'CF-Connecting-IP': `198.51.100.${i}` }, many)).status === 429) refused++
same('guesses from many addresses stop at 40', refused, 20)
same('short or missing password setting: nobody gets in', [(await enter('short', {}, { APP_PASSWORD: 'short' })).body.error, (await enter('', {}, { APP_PASSWORD: '' })).body.error], ['PASSWORD_NOT_SET', 'PASSWORD_NOT_SET'])

console.log(failures ? `${failures} failure(s)` : 'all sign-in checks passed')
process.exit(failures ? 1 : 0)
