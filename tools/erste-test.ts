// Checks how the app asks Erste for balances and operations, against a fake bank. All data is invented.
// Usage: npx tsx tools/erste-test.ts
import { generateKeyPairSync, webcrypto } from 'node:crypto'
import worker from '../worker/src/index'

if (!globalThis.crypto) Object.assign(globalThis, { crypto: webcrypto })
let failures = 0
const same = (label: string, got: unknown, want: unknown) => {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${ok ? '' : ` — ${JSON.stringify(got)}, expected ${JSON.stringify(want)}`}`)
}

const account = (n: number, currency: string) => ({ uid: `uid${n}`, hash: `h${n}`, iban: `PL0000000000000000000000000${n}`, currency, product: 'Тест' })
const kept = new Map<string, string>([
  ['nalogi-banks-v1', JSON.stringify({ workerUrl: '', secret: '' })],
  ['nalogi-erste-session-v1', JSON.stringify({ id: 's', bank: 'Тест', validUntil: '', createdAt: 1, accounts: [account(1, 'PLN'), account(2, 'USD'), account(3, 'EUR')] })],
])
Object.assign(globalThis, { localStorage: { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) } })

let asked: string[] = []
let bank: (path: string) => [number, unknown] = () => [200, {}]
const realFetch = globalThis.fetch
globalThis.fetch = (async (url: string) => {
  const path = String(url).replace('./api/accounts/', '')
  asked.push(path)
  const [status, body] = bank(path)
  return new Response(JSON.stringify(body), { status })
}) as typeof fetch
const { getBanks, refreshNow } = await import('../src/banks/erste')
const refresh = async () => {
  asked = []
  await refreshNow()
  return asked
}
const balance = { balances: [{ balance_type: 'ITAV', balance_amount: { amount: '10.00', currency: 'PLN' } }] }
const rows = { transactions: [{ entry_reference: 'r1', status: 'BOOK', booking_date: new Date().toISOString().slice(0, 10), transaction_amount: { amount: '1', currency: 'PLN' } }] }
const failure = (code: string, status = 400): [number, unknown] => [status, { error: code, message: 'x' }]
const day = (back: number) => new Date(Date.now() - back * 86400_000).toISOString().slice(0, 10)

// account 1 works, 2 can't give the whole history, 3 is limited
bank = (path) => {
  if (path.startsWith('uid3')) return failure('ASPSP_RATE_LIMIT_EXCEEDED', 429)
  if (path.includes('balances')) return [200, balance]
  if (path.startsWith('uid2') && path.includes('longest')) return failure('ASPSP_ERROR')
  return [200, path.startsWith('uid2') ? { transactions: [] } : rows]
}
same('balance first; recent days when the whole history fails; a limited account is asked once', await refresh(), [
  'uid1/balances', 'uid1/transactions?strategy=longest', 'uid2/balances', 'uid2/transactions?strategy=longest', `uid2/transactions?date_from=${day(89)}`, 'uid3/balances',
])
same('one short message', getBanks().error, '·0003: Банк ограничил число запросов, попробуй часов через 6')
same('operations and times are stored', ['h1', 'h2', 'h3'].map((h) => [getBanks().data[h].booked.length, !!getBanks().data[h].balanceAt, !!getBanks().data[h].fetchedAt]), [[1, true, true], [0, true, true], [0, false, false]])
bank = (path) => (path.includes('balances') ? [200, balance] : [200, rows])
same('an account without the whole history is marked', ['h1', 'h2'].map((h) => !!getBanks().data[h].recentOnly), [false, true])
same('next time only new days, the failed account from the start', await refresh(), [
  'uid1/balances', `uid1/transactions?date_from=${day(10)}`, 'uid2/balances', `uid2/transactions?date_from=${day(89)}`, 'uid3/balances', 'uid3/transactions?strategy=longest',
])
same('no error left', getBanks().error, null)
bank = () => failure('ASPSP_RATE_LIMIT_EXCEEDED', 429)
await refresh()
same('one reason for all accounts is told once', getBanks().error, '·0001, ·0002, ·0003: Банк ограничил число запросов, попробуй часов через 6')

// the Worker tells the bank that the customer is there
const sent: Record<string, string>[] = []
globalThis.fetch = (async (_: unknown, init: RequestInit) => {
  sent.push(init.headers as Record<string, string>)
  return new Response('{}')
}) as typeof fetch
const pem = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' }) as string
const env = { EB_APP_ID: 'a', EB_PRIVATE_KEY: pem, APP_SECRET: 's'.repeat(24) }
const id = '00000000-0000-4000-8000-000000000001'
const headers = { Authorization: `Bearer ${env.APP_SECRET}` }
await worker.fetch(new Request(`https://w.test/accounts/${id}/balances`, { headers: { ...headers, 'CF-Connecting-IP': '192.0.2.1', 'User-Agent': 'Phone' } }), env)
await worker.fetch(new Request(`https://w.test/accounts/${id}/transactions`, { headers }), env)
same('customer headers: both or none', sent.map((h) => [h['Psu-Ip-Address'] ?? null, h['Psu-User-Agent'] ?? null]), [['192.0.2.1', 'Phone'], [null, null]])
globalThis.fetch = realFetch

console.log(failures ? `${failures} failure(s)` : 'all Erste checks passed')
process.exit(failures ? 1 : 0)
