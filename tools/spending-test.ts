// Checks what counts as spending and how it is sorted, outside the browser. All data is invented.
// Usage: npx tsx tools/spending-test.ts
import { webcrypto } from 'node:crypto'
import type { AccountData, ErsteAccount, RawTx } from '../src/banks/erste'
import type { MonoData, MonoRow } from '../src/banks/mono'
import {
  categoryOf, correctCategory, mccCategory, merchantKey, missingAccounts, monthSpending, nameCategory, shiftMonth, spendOps,
} from '../src/spending'
import { normalize } from '../src/store'
import { decrypt, encrypt } from '../src/sync'
import type { Rates, SpendingRules } from '../src/types'

if (!globalThis.crypto) Object.assign(globalThis, { crypto: webcrypto })
let failures = 0
const same = (label: string, got: unknown, want: unknown) => {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${ok ? '' : ` — ${JSON.stringify(got)}, expected ${JSON.stringify(want)}`}`)
}

/* ---------- guessing the category ---------- */

same('merchant codes, ranges included', [5411, 5814, 3301, 3750, 8062, 742, 4829, 1, null].map(mccCategory),
  ['food', 'cafe', 'travel', 'travel', 'health', 'pets', 'people', null, null])
same('names, for a bank without codes',
  ['ŻABKA Z1234 K.1', 'UBER *TRIP', 'Uber Eats', 'BOLT.EU/O/1', 'GOOGLE *Play', 'PLAY S.A.', 'Playa Bar 5', 'BP-Anna 12', 'Bpost', 'Urząd Skarbowy Test', 'ZUS', 'Сільпо', 'Щось невідоме'].map(nameCategory),
  ['food', 'taxi', 'cafe', 'taxi', 'digital', 'bills', null, 'car', null, 'tax', 'tax', 'food', null])
same('a merchant without its shop numbers', ['Żabka Z1234 K.1', 'Biedronka 77', 'АТБ №12', '+380 00 000'].map(merchantKey), ['zabka k 1', 'biedronka', 'атб', '380 00 000'].map((s) => s.replace(' 1', '')))

/* ---------- Monobank ---------- */

const RATES: Rates = { usd: { buy: 40, sell: 41 }, eur: { buy: 45, sell: 46 }, pln: { cross: 10 }, date: 0, fetchedAt: 0, source: 'monobank' }
const at = (day: string, hour = 12) => Date.parse(`${day}T${String(hour).padStart(2, '0')}:00:00Z`) / 1000
const FOP_IBAN = 'UA110000000000000000000000001'
const ERSTE_IBAN = 'PL22000000000000000000000002'
const account = (id: string, type: string, currencyCode: number, iban: string | null) => ({ id, type, currencyCode, balance: 0, creditLimit: 0, iban, last4: id.slice(-4) })
const saved = {
  accounts: [account('black-0001', 'black', 980, 'UA330000000000000000000000003'), account('white-0002', 'white', 980, null), account('fop-usd-3', 'fop', 840, FOP_IBAN), account('fop-uah-4', 'fop', 980, 'UA440000000000000000000000004'), account('eur-0005', 'black', 978, null)],
  jars: [{ id: 'j1', title: 'податки 4 квартал', currencyCode: 980, balance: 0 }],
}
let n = 0
const row = (day: string, hryvnias: number, mcc: number, description: string, more: Partial<MonoRow> = {}): MonoRow =>
  ({ id: `r${++n}`, time: at(day), amount: Math.round(hryvnias * 100), mcc, description, ...more })
const full = (id: string, rows: MonoRow[], more: Partial<MonoData> = {}): MonoData => ({ id, rows, from: at('2025-12-20'), to: at('2026-12-27'), ...more })

const shop = row('2026-12-10', -500, 5262, 'Крамниця 12')
const black = [
  row('2026-12-01', -100, 5411, 'Продукти\nКиїв'),
  row('2026-12-02', -200, 4121, 'Таксі', { hold: true }),
  row('2026-12-02', 50, 4121, 'Таксі'), // part of a hold comes back with the shop's code
  shop,
  row('2026-12-11', 120, 5262, 'Скасування. Крамниця 34'),
  row('2026-12-12', -1000, 4829, 'Переказ на картку'), // arrives on the white card
  row('2026-12-13', -700, 4829, 'Переказ на картку'), // arrives nowhere: someone else's
  row('2026-12-14', -300, 4829, 'Поповнення «податки 4 квартал»'),
  row('2026-12-14', -80, 4829, 'Поповнення «Чужий збір»'),
  row('2026-12-15', 5000, 4829, 'Вiд: Хтось Т.'),
  row('2026-12-31', -10, 5999, 'Північ', { time: Date.UTC(2026, 11, 31, 23, 0) / 1000 }), // already January in Kyiv
  row('2026-11-05', -400, 5411, 'Продукти'),
  row('2026-11-28', -900, 5411, 'Продукти'),
]
const data: Record<string, MonoData> = {
  'black-0001': full('black-0001', black),
  'white-0002': full('white-0002', [row('2026-12-12', 1000, 4829, 'З чорної картки', { time: at('2026-12-12') + 1 })]),
  'fop-usd-3': full('fop-usd-3', [row('2026-12-16', -100, 4829, 'Продаж'), row('2026-12-17', -50, 4829, 'Payment', { counterIban: ERSTE_IBAN })]),
  'fop-uah-4': full('fop-uah-4', [
    row('2026-12-16', 4080, 4829, 'Зарахування', { time: at('2026-12-16') + 5 }),
    row('2026-12-18', -600, 4829, 'Оплата', { counterIban: 'UA558999980000000000000000005' }),
    row('2026-12-18', -90, 4829, 'Єдиний соціальний внесок'),
    row('2026-12-19', -15, 4829, 'Комісія за операцію'),
  ]),
  'eur-0005': full('eur-0005', [row('2026-12-20', -10, 5812, 'Cafe Test')]),
}
const none = { accounts: [] as ErsteAccount[], data: {} as Record<string, AccountData> }
const pln: ErsteAccount = { uid: 'u', hash: 'h'.repeat(20), iban: ERSTE_IBAN, currency: 'PLN', product: 'Konto' }
const signedIn = { accounts: [pln], data: {} as Record<string, AccountData> }
const mono = { saved, data }
const ops = spendOps(mono, signedIn, RATES)
const december = monthSpending(ops, undefined, RATES, '2026-12')
const flat = (m: typeof december) => Object.fromEntries([...m.counted, ...m.skipped].map((c) => [c.id, Math.round(c.sum * 100) / 100]))
same('December by category', flat(december), { people: 780, cafe: 450, shops: 380, taxi: 150, food: 100, fees: 15, own: 1000 + 300 + 4000 + 2000, tax: 690 })
same('without Erste its account is not known as own', flat(monthSpending(spendOps(mono, none, RATES), undefined, RATES, '2026-12')).own, 5300)
same('the total leaves out own transfers and taxes', december.total, 1875)
same('incoming money is not shown', ops.some((o) => o.title.includes('Хтось')), false)
same('a refund keeps the shop\'s name', ops.find((o) => o.note.startsWith('Скасування'))?.title, 'Крамниця 34')
same('a transfer whose other half is not loaded is a transfer', flat(monthSpending(spendOps({ saved, data: { 'black-0001': data['black-0001'] } }, none, RATES), undefined, RATES, '2026-12')).people, 1780)
same('the day is Kyiv\'s', ops.find((o) => o.title === 'Північ')?.date, '2027-01-01')
same('the same days of the month before', [monthSpending(ops, undefined, RATES, '2026-11', 27).total, monthSpending(ops, undefined, RATES, '2026-11').total], [400, 1300])
same('no rates yet: foreign money is not counted as zero in silence', monthSpending(spendOps(mono, none, null), undefined, null, '2026-12').unpriced, 3)
same('months', [shiftMonth('2026-01', -1), shiftMonth('2026-12', 1)], ['2025-12', '2027-01'])

/* ---------- corrections ---------- */

const op = ops.find((o) => o.id === `mono:${shop.id}`)!
const twin = ops.find((o) => o.title === 'Крамниця 34')!
const both = ops.filter((o) => o.merchant === op.merchant)
same('shops of one merchant are found', both.length, 2)
const one = correctCategory(undefined, op, 'home', null)
same('one operation', [categoryOf(op, one), categoryOf(twin, one)], ['home', 'shops'])
const all = correctCategory(one, op, 'tech', both)
same('the whole merchant, earlier corrections included', [categoryOf(op, all), categoryOf(twin, all), Object.keys(all.ops).length], ['tech', 'tech', 0])
const except = correctCategory(all, twin, 'skip', null)
same('an operation wins over its merchant', [categoryOf(op, except), categoryOf(twin, except)], ['tech', 'skip'])
same('"not spending" leaves the total', monthSpending(ops, correctCategory(undefined, op, 'skip', both), RATES, '2026-12').total, 1875 - 380)
const back = correctCategory(except, twin, null, null)
same('taking back: first the operation, then the merchant', [categoryOf(twin, back), categoryOf(twin, correctCategory(back, twin, null, null))], ['tech', 'shops'])
same('a category this version does not know is ignored', categoryOf(op, { ops: { [op.id]: 'later' }, merchants: {} }), 'shops')
same('the rules given are not changed', one, { ops: { [op.id]: 'home' }, merchants: {} })

const base = { app: 'nalogi', years: {}, accounts: [] }
const rules: SpendingRules = { ops: { 'mono:1': 'home' }, merchants: { атб: 'food' } }
same('rules are kept with the data, junk is not', [
  normalize({ ...base, spending: { ...rules, merchants: { атб: 'food', x: 5 } } }).spending, 'spending' in normalize(base), 'spending' in normalize({ ...base, spending: 'x' }),
], [rules, false, false])
same('rules go through the sync file', (await decrypt(await encrypt(normalize({ ...base, spending: rules }), 'invented password'), 'invented password')).spending, rules)

/* ---------- Erste ---------- */

const raw = (day: string, sum: string, more: Partial<RawTx>): { key: string; raw: RawTx } =>
  ({ key: `e:${++n}`, raw: { status: 'BOOK', booking_date: day, credit_debit_indicator: 'DBIT', transaction_amount: { amount: sum, currency: 'PLN' }, ...more } })
const stored: AccountData = {
  hash: pln.hash, historyComplete: true, fetchedAt: at('2026-12-27') * 1000,
  booked: [
    raw('2026-12-03', '20.00', { remittance_information: ['DOP. VISA 000000******0000 PŁATNOŚĆ KARTĄ 20.00 PLN ŻABKA Z0001 MIASTO'] }),
    raw('2026-12-03', '30.00', { creditor: { name: 'Sklep Testowy' }, merchant_category_code: '5912' }),
    raw('2026-12-04', '40.00', { creditor: { name: 'Ja' }, creditor_account: { iban: FOP_IBAN } }),
    raw('2026-12-05', '50.00', { creditor: { name: 'Nieznany' } }),
    raw('2026-12-06', '60.00', { credit_debit_indicator: 'CRDT', debtor: { name: 'Pracodawca' } }),
    raw('2026-12-07', '5.00', { credit_debit_indicator: 'CRDT', debtor: { name: 'Allegro' }, remittance_information: ['Zwrot'] }),
  ],
  pending: [{ ...raw('2026-12-26', '7.00', { creditor: { name: 'Lidl' } }), raw: { status: 'PDNG', value_date: '2026-12-26', credit_debit_indicator: 'DBIT', transaction_amount: { amount: '7.00', currency: 'PLN' }, creditor: { name: 'Lidl' } } }],
}
const erste = { accounts: [pln], data: { [pln.hash]: stored } }
const polish = spendOps({ saved, data: {} }, erste, RATES)
same('Erste by category, in hryvnias', flat(monthSpending(polish, undefined, RATES, '2026-12')), { other: 500, health: 300, food: 270, shops: -50, own: 400 })
same('the shop is found inside the bank\'s text', polish.find((o) => o.auto === 'food' && !o.pending)?.title, 'ŻABKA Z0001 MIASTO')
same('operations have one id everywhere', new Set([...ops, ...polish].map((o) => o.id)).size, ops.length + polish.length)

/* ---------- what is not loaded ---------- */

const missing = (m: typeof mono, e: typeof erste, month: string) => missingAccounts(m, e, month)
same('everything is here', missing(mono, erste, '2026-12'), [])
same('Mono: still loading back', missing({ saved, data: { ...data, 'white-0002': full('white-0002', [], { from: at('2026-12-05') }) } }, none, '2026-12'), ['Mono Белая ·0002'])
same('Mono: an account without operations is not waited for', missing({ saved, data: { ...data, 'white-0002': full('white-0002', [], { from: at('2026-12-05'), empty: 3 }) } }, none, '2026-12'), [])
same('Mono: half of a window', missing({ saved, data: { ...data, 'white-0002': full('white-0002', [], { partial: { from: at('2026-11-20'), to: at('2026-11-25'), end: at('2026-12-20') } }) } }, none, '2026-11'), ['Mono Белая ·0002'])
const recent = { accounts: [pln], data: { [pln.hash]: { ...stored, recentOnly: true } } }
same('Erste: only the recent days', ['2026-12', '2026-09'].map((m) => missing(mono, recent, m).length), [0, 1])
same('Erste: never read', missing(mono, { accounts: [pln], data: {} }, '2026-12').length, 1)

console.log(failures ? `${failures} failure(s)` : 'all spending checks passed')
process.exit(failures ? 1 : 0)
