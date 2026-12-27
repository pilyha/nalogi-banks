// Checks how the Worker keeps bank keys typed into the app. The banks are fake, all values are invented.
// Usage: npx tsx tools/keys-test.ts
import { generateKeyPairSync, webcrypto } from 'node:crypto'
import worker, { KeyStore, LoginLimit } from '../worker/src/index'

if (!globalThis.crypto) Object.assign(globalThis, { crypto: webcrypto })
let failures = 0
const same = (label: string, got: unknown, want: unknown) => {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${ok ? '' : ` — ${JSON.stringify(got)}, expected ${JSON.stringify(want)}`}`)
}

const HOME = 'https://app.example'
const storage = () => {
  const kept = new Map<string, unknown>()
  return { kept, get: async (k: string) => kept.get(k) as any, put: async (k: string, v: unknown) => void kept.set(k, v), delete: async (k: string) => kept.delete(k) }
}
const binding = (one: { fetch(url: string, init?: RequestInit): Promise<Response> }) => ({ idFromName: () => '', get: () => one })
const copy = (more: Record<string, string> = {}) => {
  const s = storage()
  return { stored: s.kept, env: { APP_PASSWORD: 'invented-password-1', KEYS: binding(new KeyStore({ storage: s })), LOGIN_LIMIT: binding(new LoginLimit({ storage: storage() })), ALLOWED_ORIGINS: 'https://pages.example', ...more } }
}

// the fake banks: which token and key were used, and whether they are right
const MONO = 'invented_mono_token_0000000000000001'
const MONO2 = 'invented_mono_token_0000000000000002'
const APP = '00000000-0000-4000-8000-00000000000a'
const newPem = () => generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' }) as string
const pem = newPem()
let used: string[] = []
let monoStatus = 200
let application: [number, unknown] = [200, { active: true }]
globalThis.fetch = (async (url: string | URL, init: RequestInit) => {
  const h = init.headers as Record<string, string>
  if (String(url).includes('monobank')) {
    used.push(h['X-Token'])
    const status = [MONO, MONO2, 'from-cloudflare'].includes(h['X-Token']) ? monoStatus : 403
    return new Response(JSON.stringify({ accounts: [{ id: 'a1', type: 'black', currencyCode: 980, balance: 100 }], jars: [] }), { status })
  }
  const kid = JSON.parse(atob(h.Authorization.split(' ')[1].split('.')[0])).kid
  used.push(`${kid.slice(-1)} ${new URL(url).pathname}`)
  return new Response(JSON.stringify(application[1]), { status: application[0] })
}) as typeof fetch

type Env = ReturnType<typeof copy>['env']
const signIn = async (env: Env) => {
  const res = await worker.fetch(new Request(`${HOME}/api/login`, { method: 'POST', headers: { Origin: HOME }, body: JSON.stringify({ password: env.APP_PASSWORD }) }), env)
  return (res.headers.get('Set-Cookie') ?? '').split(';')[0]
}
const ask = async (env: Env, Cookie: string, path: string, body?: unknown, Origin = HOME) => {
  used = []
  const res = await worker.fetch(new Request(`${HOME}/api${path}`, { method: body ? 'POST' : 'GET', headers: { Cookie, ...(body ? { Origin } : {}) }, body: body ? JSON.stringify(body) : undefined }), env)
  const answer = (await res.json()) as any
  return [res.status, answer.error ?? answer] as [number, any]
}

// a copy made with the button: only a password
const { env, stored } = copy()
const cookie = await signIn(env)
same('a copy with only a password lets its owner in', (await ask(env, cookie, '/me'))[1], { app: 'nalogi', signedIn: true })
same('no keys at first', await ask(env, cookie, '/keys'), [200, { mono: null, erste: null }])
same('the banks say what is missing', [(await ask(env, cookie, '/mono/client-info'))[1], (await ask(env, cookie, '/info'))[1]], ['MONO_NOT_CONFIGURED', 'NOT_CONFIGURED'])
same('nobody without a sign-in saves a key', await ask(env, '', '/keys/mono', { token: MONO }), [401, 'SIGNED_OUT'])
same('another site can not save a key', await ask(env, cookie, '/keys/mono', { token: MONO }, 'https://pages.example'), [403, 'ORIGIN_NOT_ALLOWED'])

same('a wrong text is not even sent', [await ask(env, cookie, '/keys/mono', { token: 'short' }), used], [[400, 'MONO_TOKEN_FORMAT'], []])
same('a token Monobank refuses is not saved', [await ask(env, cookie, '/keys/mono', { token: MONO.replace('1', '9') }), stored.has('mono')], [[502, 'MONO_BAD_TOKEN'], false])
monoStatus = 429
same('too early: not saved', [await ask(env, cookie, '/keys/mono', { token: MONO }), stored.has('mono')], [[429, 'MONO_RATE_LIMIT'], false])
monoStatus = 200
const savedMono = await ask(env, cookie, '/keys/mono', { token: ` ${MONO} ` })
same('a good token is saved and brings the accounts', [savedMono[0], savedMono[1].accounts.length], [200, 1])
await ask(env, cookie, '/mono/client-info')
same('then it is used', used, [MONO])

same('Erste: bad id', await ask(env, cookie, '/keys/erste', { appId: 'x', privateKey: pem }), [400, 'EB_APP_ID_FORMAT'])
same('Erste: another file', await ask(env, cookie, '/keys/erste', { appId: APP, privateKey: '-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----' }), [400, 'EB_KEY_FORMAT'])
same('Erste: a broken key', await ask(env, cookie, '/keys/erste', { appId: APP, privateKey: '-----BEGIN PRIVATE KEY-----\nAAAA\n-----END PRIVATE KEY-----' }), [400, 'EB_KEY_FORMAT'])
application = [401, {}]
same('Erste: refused', [await ask(env, cookie, '/keys/erste', { appId: APP, privateKey: pem }), stored.has('erste')], [[400, 'EB_KEY_REFUSED'], false])
application = [200, { active: false }]
same('Erste: not active yet', [await ask(env, cookie, '/keys/erste', { appId: APP, privateKey: pem }), stored.has('erste')], [[400, 'EB_NOT_ACTIVE'], false])
application = [200, { active: true }]
same('Erste: saved', await ask(env, cookie, '/keys/erste', { appId: APP, privateKey: pem.replace(/\n/g, '\r\n') }), [200, {}])
await ask(env, cookie, `/sessions/${APP}`)
same('then it is used', used, [`a /sessions/${APP}`])
same('only the fact is told', await ask(env, cookie, '/keys'), [200, { mono: 'app', erste: 'app' }])
const texts = [...stored.values()].join(' ')
same('stored encrypted', [texts.includes(MONO), texts.includes('PRIVATE'), texts.includes(APP), texts.includes(btoa(MONO).slice(0, 20))], [false, false, false, false])
same('no way to read a key', [(await ask(env, cookie, '/keys/mono'))[0], (await ask(env, cookie, '/keys/seed'))[0], (await ask(env, cookie, '/keys/remove', { bank: 'seed' }))[0]], [404, 404, 404])
same('no old way in without APP_SECRET', (await worker.fetch(new Request(`${HOME}/mono/client-info`, { headers: { Authorization: `Bearer ${stored.get('seed')}` } }), env)).status, 401)

const changed = { ...env, APP_PASSWORD: 'invented-password-2' }
same('a new password: signed out', (await ask(changed, cookie, '/me'))[1].signedIn, false)
same('and the keys have to be typed again', await ask(changed, await signIn(changed), '/keys'), [200, { mono: null, erste: null }])
await ask(env, cookie, '/keys/remove', { bank: 'mono' })
same('removed', [(await ask(env, cookie, '/keys'))[1], stored.has('mono')], [{ mono: null, erste: 'app' }, false])

// the Worker set up by scripts: keys and APP_SECRET are Cloudflare secrets
const own = copy({ APP_SECRET: 's'.repeat(24), MONO_TOKEN: 'from-cloudflare', EB_APP_ID: APP.replace(/a$/, 'b'), EB_PRIVATE_KEY: pem })
const mine = await signIn(own.env)
same('keys from secrets still work', await ask(own.env, mine, '/keys'), [200, { mono: 'cloudflare', erste: 'cloudflare' }])
await ask(own.env, mine, '/mono/client-info')
same('the secret is used', used, ['from-cloudflare'])
await ask(own.env, mine, '/keys/mono', { token: MONO2 })
await ask(own.env, mine, '/mono/client-info')
same('a key from the app wins', used, [MONO2])
const renamed = { ...own.env, APP_PASSWORD: 'invented-password-3' }
same('with APP_SECRET a new password keeps the keys', (await ask(renamed, await signIn(renamed), '/keys'))[1].mono, 'app')
await ask(own.env, mine, '/keys/remove', { bank: 'mono' })
await ask(own.env, mine, '/mono/client-info')
same('removed: the secret is used again', used, ['from-cloudflare'])

console.log(failures ? `${failures} failure(s)` : 'all key checks passed')
process.exit(failures ? 1 : 0)
