import { accountNumberKey, accountTxs, type AccountData, type BankTx, type ErsteAccount } from './banks/erste'
import { CODES, EMPTY_LIMIT, monoItems, rowDate, type MonoAccount, type MonoData, type MonoJar, type MonoRow } from './banks/mono'
import { rateToUAH } from './calc'
import type { Currency, Rates, SpendingRules } from './types'

/*
 * What the bank operations were spent on.
 *
 * Operations stay on this device as the banks sent them; the spending view is
 * built from them each time.  Only the user's own corrections (one operation or
 * a whole merchant) are part of the app's data and go to the other devices.
 *
 * Counted: money that left the user's accounts, minus refunds.  Not counted:
 * transfers between own accounts and jars, taxes, and all incoming money.
 */

/* ---------- categories ---------- */

export const CATEGORIES = [
  { id: 'food', name: 'Продукты' },
  { id: 'cafe', name: 'Кафе и рестораны' },
  { id: 'taxi', name: 'Такси' },
  { id: 'transport', name: 'Транспорт' },
  { id: 'car', name: 'Авто' },
  { id: 'home', name: 'Дом и ремонт' },
  { id: 'bills', name: 'Жильё и связь' },
  { id: 'health', name: 'Здоровье' },
  { id: 'beauty', name: 'Красота' },
  { id: 'clothes', name: 'Одежда' },
  { id: 'tech', name: 'Техника' },
  { id: 'digital', name: 'Подписки и сервисы' },
  { id: 'fun', name: 'Развлечения и спорт' },
  { id: 'travel', name: 'Путешествия' },
  { id: 'kids', name: 'Дети' },
  { id: 'pets', name: 'Животные' },
  { id: 'edu', name: 'Книги и учёба' },
  { id: 'shops', name: 'Магазины и доставка' },
  { id: 'charity', name: 'Благотворительность' },
  { id: 'people', name: 'Переводы' },
  { id: 'cash', name: 'Наличные' },
  { id: 'state', name: 'Госуслуги и страховки' },
  { id: 'fees', name: 'Комиссии' },
  { id: 'other', name: 'Другое' },
  { id: 'own', name: 'Между своими счетами', skipped: true },
  { id: 'tax', name: 'Налоги', skipped: true },
  { id: 'skip', name: 'Не трата', skipped: true },
] as const

export type CategoryId = (typeof CATEGORIES)[number]['id']

const NAMES = new Map<string, string>(CATEGORIES.map((c) => [c.id, c.name]))
export const categoryName = (id: CategoryId) => NAMES.get(id)!
/** left out of the total */
export const isSkipped = (id: CategoryId) => id === 'own' || id === 'tax' || id === 'skip'

/** Merchant category codes; a pair is a range. */
const MCC: [CategoryId, (number | [number, number])[]][] = [
  ['food', [5411, 5422, 5441, 5451, 5462, 5499, 5921]],
  ['cafe', [[5811, 5814]]],
  ['taxi', [4121]],
  ['transport', [4011, 4111, 4112, 4131, 4784, 4789, 7523]],
  ['car', [5013, 5511, 5521, [5531, 5533], 5541, 5542, 5551, 5552, 5571, 5983, 7531, 7534, 7535, 7538, 7542, 7549]],
  ['home', [1520, 1711, 1731, 1740, 1750, 1761, 1771, 1799, 5021, 5072, 5198, 5200, 5211, 5231, 5251, 5261, [5712, 5714], 5718, 5719, 5950, 7217, 7349, 7641]],
  ['bills', [4812, 4813, 4814, 4816, 4821, 4899, 4900, 6513]],
  ['health', [4119, 5047, 5122, 5292, 5295, 5912, 5975, 5976, [8011, 8099]]],
  ['beauty', [5977, 7230, 7297, 7298]],
  ['clothes', [5094, 5137, 5139, 5611, 5621, 5631, 5651, 5655, 5661, 5681, 5691, [5697, 5699], 5931, 5944, 5948, 5949, 7210, 7211, 7216, 7251, 7296]],
  ['tech', [5044, 5045, 5046, 5065, 5722, 5732, 5734, 5946, 7622, 7623, 7629]],
  ['digital', [5735, [5815, 5818], 5968, 7372, 7375, 7379]],
  ['fun', [5733, 5940, 5941, 5970, 5971, 7221, 7829, 7832, 7841, 7911, 7922, 7929, 7932, 7933, 7941, [7991, 7999]]],
  ['travel', [[3000, 3999], 4411, 4457, 4511, 4582, 4722, 7011, 7012, 7032, 7033, 7512, 7513, 7519]],
  ['kids', [5641, 5945, 8351]],
  ['pets', [742, 5995]],
  ['edu', [5111, 5192, 5942, 5943, 5994, 8211, 8220, 8241, 8244, 8249, 8299]],
  ['shops', [4214, 4215, 5262, 5300, 5309, 5310, 5311, 5331, 5399, 5932, 5937, 5947, 5964, 5965, 5966, 5967, 5969, 5972, 5973, 5992, 5993, 5996, 5997, 5999, 9402]],
  ['charity', [8398, 8641, 8651, 8661]],
  ['people', [4829, 6012, 6050, 6051, 6211, 6536, 6537, 6538, 6540]],
  ['cash', [6010, 6011]],
  ['state', [5960, 6300, 6381, 6399, 8111, 9211, 9222, 9223, 9399, 9405]],
  ['tax', [9311]],
]

export function mccCategory(mcc: number | null | undefined): CategoryId | null {
  if (!mcc) return null
  for (const [id, codes] of MCC) {
    if (codes.some((c) => (typeof c === 'number' ? c === mcc : mcc >= c[0] && mcc <= c[1]))) return id
  }
  return null
}

/** Lower case, no accents or punctuation, a space on both sides: "Żabka Z-12" -> " zabka z 12 ". */
const plain = (s: string) =>
  ` ${s.toLowerCase().replace(/ł/g, 'l').normalize('NFD').replace(/\p{M}+/gu, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim()} `

/**
 * For a bank that sends no merchant code: the start of a word in the name decides,
 * a trailing space means the whole word.  The first match wins, so "uber eats" goes before "uber".
 */
const BY_NAME: [CategoryId, string[]][] = ([
  ['tax', ['urzad skarbowy', 'zus ', 'zaklad ubezpieczen spolecznych']],
  ['cash', ['bankomat', 'wyplata gotowki', 'atm ', 'cash withdrawal', 'банкомат']],
  ['fees', ['prowizja', 'oplata za', 'oplata miesieczna', 'комісія', 'комиссия']],
  ['cafe', ['uber eats', 'bolt food', 'glovo', 'wolt ', 'pyszne', 'mcdonald', 'kfc ', 'burger', 'pizz', 'sushi', 'kebab', 'starbucks', 'costa coffee', 'restaura', 'ristorante', 'bistro', 'cafe', 'kawiarnia', 'coffee', 'cukiernia', 'lodziarnia', 'pub ', 'ресторан', 'кафе']],
  ['taxi', ['uber', 'bolt', 'freenow', 'free now', 'taxi', 'taksowk', 'uklon', 'таксі', 'такси']],
  ['food', ['biedronka', 'lidl', 'zabka', 'auchan', 'carrefour', 'kaufland', 'dino ', 'netto ', 'stokrotka', 'aldi ', 'lewiatan', 'polomarket', 'polo market', 'delikatesy', 'intermarche', 'piekarnia', 'spolem', 'eurospar', 'spar ', 'сільпо', 'атб ', 'novus', 'продукт']],
  ['digital', ['netflix', 'spotify', 'google', 'apple com', 'itunes', 'icloud', 'youtube', 'openai', 'chatgpt', 'anthropic', 'claude', 'github', 'microsoft', 'adobe', 'hbo', 'disney', 'figma', 'notion', 'telegram']],
  ['transport', ['ztm ', 'mpk ', 'mzk ', 'jakdojade', 'pkp ', 'intercity', 'koleje', 'polregio', 'flixbus', 'skycash', 'mobiparking', 'parking', 'metro ', 'укрзалізниц']],
  ['car', ['orlen', 'bp ', 'shell', 'circle k', 'amic ', 'moya ', 'lotos', 'myjnia', 'окко', 'wog ']],
  ['bills', ['czynsz', 'orange', 't mobile', 'play ', 'polkomtel', 'plus gsm', 'vectra', 'upc ', 'netia', 'inea ', 'tauron', 'enea ', 'energa', 'pge ', 'pgnig', 'e on ', 'innogy', 'wodociag', 'київстар', 'lifecell', 'vodafone']],
  ['health', ['apteka', 'medicover', 'luxmed', 'lux med', 'enel med', 'stomatolog', 'dentyst', 'przychodnia', 'szpital', 'optyk', 'аптека', 'лікар']],
  ['beauty', ['rossmann', 'hebe ', 'sephora', 'douglas', 'fryzjer', 'barber', 'salon urody', 'booksy']],
  ['home', ['ikea', 'leroy', 'castorama', 'obi ', 'jysk', 'pepco', 'action ', 'bricomarche', 'епіцентр']],
  ['clothes', ['zara ', 'h m ', 'reserved', 'cropp', 'sinsay', 'mohito', 'ccc ', 'zalando', 'tk maxx', 'vinted', 'bershka', 'pull bear', 'massimo dutti', 'uniqlo', 'nike', 'adidas', 'eobuwie', 'modivo']],
  ['tech', ['media expert', 'media markt', 'mediamarkt', 'rtv euro', 'x kom', 'komputronik', 'morele']],
  ['fun', ['cinema', 'multikino', 'helios', 'steam', 'playstation', 'decathlon', 'multisport', 'silownia', 'fitness', 'zdrofit', 'teatr', 'ticketmaster', 'ebilet']],
  ['travel', ['booking', 'airbnb', 'ryanair', 'wizz', 'pll lot', 'lot polish', 'hotel', 'hostel', 'apartament', 'easyjet', 'lufthansa']],
  ['kids', ['smyk ', 'przedszkole', 'zlobek']],
  ['pets', ['zooplus', 'maxi zoo', 'kakadu', 'weterynar']],
  ['edu', ['empik', 'ksiegarnia', 'udemy', 'coursera', 'szkola']],
  ['shops', ['allegro', 'amazon', 'aliexpress', 'temu', 'olx', 'inpost', 'poczta', 'dhl', 'dpd', 'rozetka', 'нова пошта', 'nova post']],
  ['people', ['przelew', 'blik', 'revolut', 'переказ']],
] as [CategoryId, string[]][]).map(([id, words]) => [id, words.map((w) => ` ${plain(w).trim()}${w.endsWith(' ') ? ' ' : ''}`)])

export function nameCategory(text: string): CategoryId | null {
  const s = plain(text)
  return BY_NAME.find(([, words]) => words.some((w) => s.includes(w)))?.[0] ?? null
}

/** What makes two operations "the same merchant": the name without shop numbers. */
export function merchantKey(title: string): string {
  const words = plain(title).trim().split(' ')
  return (words.filter((w) => !/\p{N}/u.test(w)).join(' ') || words.join(' ') || title.trim()).slice(0, 80)
}

/* ---------- operations ---------- */

export interface SpendOp {
  /** the same on every device: corrections are kept under it */
  id: string
  account: string
  /** "2026-12-24" */
  date: string
  /** unix seconds, 0 when the bank gives only the day */
  time: number
  title: string
  /** the rest of what the bank says about it */
  note: string
  /** in the account's currency, negative is money out */
  amount: number
  currency: string
  pending: boolean
  merchant: string
  /** the category before the user's corrections */
  auto: CategoryId
}

const OWN_TEXT = new RegExp(
  '^(З|На) (Білої|Білу|чорної|чорну) картк|^(З|На) (гривнев|доларов|єв?ров|валютн)\\S+ рахун|^Переказ між власними рахунками'
  + '|^(Списання|Зарахування) коштів (в рамках|після) міграції рахунку|^(Часткове )?зняття (з )?банки', 'i')
const JAR = /«([^»]+)»/
const TAX_TEXT = /податк|ЄСВ|єдиного соціального|єдиний соціальний|військов(ий|ого) зб[іо]р/i
const FEE_TEXT = /^коміс/i
const REFUND_TEXT = /^скасування[. ]*|^повернення[. ]*/i
const REFUND_ERSTE = /zwrot|refund|reversal|chargeback/i
/** bank code of the State Treasury, inside a Ukrainian IBAN without its letters */
const isTreasury = (account: string | null) => account?.slice(2, 8) === '899998'

const clean = (s: string | undefined) => (s ?? '').replace(/\s+/g, ' ').trim()
/** Money coming back from a shop, unlike a salary or a transfer. */
const isPurchase = (id: CategoryId | null) => !!id && !isSkipped(id) && id !== 'people' && id !== 'cash'

export interface MonoSource {
  saved: { accounts: MonoAccount[]; jars: MonoJar[] } | null
  data: Record<string, MonoData>
}
export interface ErsteSource {
  accounts: ErsteAccount[]
  data: Record<string, AccountData>
}

/** A transfer between two of the user's cards is two rows: same moment, same money. */
const PAIR_SECONDS = 120
const PAIR_RATE_GAP = 0.05

function ownPairs(rows: { row: MonoRow; account: string; currency: string }[], rates: Rates | null): Set<string> {
  const paired = new Set<string>()
  const moves = rows.filter(({ row }) => !isPurchase(mccCategory(row.mcc))).sort((a, b) => a.row.time - b.row.time)
  const uah = (m: (typeof moves)[number]) => Math.abs(m.row.amount) * rateToUAH(m.currency as Currency, rates)
  moves.forEach((out, i) => {
    if (out.row.amount >= 0) return
    const fits = (into: (typeof moves)[number]) => {
      if (into.row.amount <= 0 || into.account === out.account || paired.has(into.row.id)) return false
      if (into.currency === out.currency) return into.row.amount === -out.row.amount
      const [a, b] = [uah(out), uah(into)]
      return a > 0 && b > 0 && Math.abs(a - b) <= PAIR_RATE_GAP * Math.max(a, b)
    }
    const near: typeof moves = []
    for (let k = i - 1; k >= 0 && out.row.time - moves[k].row.time <= PAIR_SECONDS; k--) near.push(moves[k])
    for (let k = i + 1; k < moves.length && moves[k].row.time - out.row.time <= PAIR_SECONDS; k++) near.push(moves[k])
    const into = near.filter(fits).sort((a, b) => Math.abs(a.row.time - out.row.time) - Math.abs(b.row.time - out.row.time))[0]
    if (!into) return
    paired.add(out.row.id)
    paired.add(into.row.id)
  })
  return paired
}

function monoOps(mono: MonoSource, own: Set<string>, rates: Rates | null): SpendOp[] {
  const items = monoItems(mono.saved)
  const jars = new Set((mono.saved?.jars ?? []).map((j) => clean(j.title).toLowerCase()).filter(Boolean))
  const rows = items.flatMap((a) => (mono.data[a.id]?.rows ?? []).map((row) => ({ row, account: a.id, label: a.label, currency: a.currency })))
  const paired = ownPairs(rows, rates)

  return rows.flatMap(({ row, label, currency }): SpendOp[] => {
    const text = clean(row.description)
    const title = text.replace(REFUND_TEXT, '') || text || '—'
    const counter = accountNumberKey(row.counterIban)
    const byCode = mccCategory(row.mcc)
    const jar = JAR.exec(text)?.[1]
    const auto: CategoryId =
      paired.has(row.id) || (counter && own.has(counter)) || OWN_TEXT.test(text) || (jar && jars.has(clean(jar).toLowerCase())) ? 'own'
      : isTreasury(counter) || TAX_TEXT.test(text) ? 'tax'
      : FEE_TEXT.test(text) ? 'fees'
      : byCode ?? nameCategory(title) ?? 'other'
    if (row.amount > 0 && (isSkipped(auto) || !(REFUND_TEXT.test(text) || isPurchase(byCode)))) return []
    return [{
      id: `mono:${row.id}`, account: `Mono ${label}`, date: rowDate(row), time: row.time, title,
      note: [title === text ? '' : text, clean(row.comment)].filter(Boolean).join(' · '),
      amount: row.amount / 100, currency, pending: !!row.hold, merchant: merchantKey(title), auto,
    }]
  })
}

/** "DOP. VISA 4242****1234 PŁATNOŚĆ KARTĄ 25.00 PLN SKLEP 12 MIASTO" -> "SKLEP 12 MIASTO" */
function shortText(text: string): string {
  const s = text
    .replace(/\S*\*{2,}\S*/g, ' ')
    .replace(/\d+[.,]\d{2} ?[A-Z]{3}(?![A-Za-z])/g, ' ')
    .replace(/\d{1,4}[-./]\d{1,2}[-./]\d{2,4}/g, ' ')
    .replace(/p[łl]atno[śs][ćc] (kart[ąa]|blik)|transakcja kart[ąa]|zakup (przy u[żz]yciu karty|kart[ąa]|blik)|(^| )dop\.|(^| )(visa|mastercard|mc)(?= )/gi, ' ')
    .replace(/\d{5,}/g, ' ')
    .replace(/^[\s·,.:;-]+|[\s·,.:;-]+$/g, '')
  return clean(s) || text
}

const ersteName = (a: ErsteAccount) => `Erste ·${a.iban?.slice(-4) ?? '????'}`

function ersteOps(erste: ErsteSource, own: Set<string>): SpendOp[] {
  return erste.accounts.flatMap((account) =>
    accountTxs(account, erste.data[account.hash], own).flatMap((t: BankTx): SpendOp[] => {
      const title = clean(t.party ?? '') || shortText(t.text)
      const byCode = mccCategory(t.mcc ? Number(t.mcc) : null)
      const auto: CategoryId = t.own ? 'own' : byCode ?? nameCategory(title) ?? nameCategory(t.text) ?? 'other'
      if (!t.date || (t.amount > 0 && (isSkipped(auto) || !(REFUND_ERSTE.test(t.text) || isPurchase(byCode))))) return []
      return [{
        id: `erste:${account.hash.slice(0, 12)}:${t.key}`, account: ersteName(account), date: t.date, time: 0, title,
        note: t.text === title ? '' : t.text, amount: t.amount, currency: t.currency, pending: !t.booked, merchant: merchantKey(title), auto,
      }]
    }))
}

/** Everything that left the accounts and what came back from shops, newest first. */
export function spendOps(mono: MonoSource, erste: ErsteSource, rates: Rates | null): SpendOp[] {
  const own = new Set([...(mono.saved?.accounts ?? []), ...erste.accounts].map((a) => accountNumberKey(a.iban)).filter((x): x is string => !!x))
  return [...monoOps(mono, own, rates), ...ersteOps(erste, own)].sort((a, b) => b.date.localeCompare(a.date) || b.time - a.time)
}

/* ---------- a month ---------- */

const known = (id: unknown) => (typeof id === 'string' && NAMES.has(id) ? (id as CategoryId) : undefined)

/** The user's word about the operation, then about its merchant, then our guess. */
export const categoryOf = (op: SpendOp, rules: SpendingRules | undefined): CategoryId =>
  known(rules?.ops[op.id]) ?? known(rules?.merchants[op.merchant]) ?? op.auto

/**
 * The rules after the user's choice: for one operation, or for the whole merchant
 * when `same` lists its operations.  `null` takes the last correction back.
 */
export function correctCategory(rules: SpendingRules | undefined, op: SpendOp, id: CategoryId | null, same: SpendOp[] | null): SpendingRules {
  const next = { ops: { ...rules?.ops }, merchants: { ...rules?.merchants } }
  if (!id) {
    if (next.ops[op.id]) delete next.ops[op.id]
    else delete next.merchants[op.merchant]
  } else if (same) {
    for (const o of same) delete next.ops[o.id]
    next.merchants[op.merchant] = id
  } else {
    next.ops[op.id] = id
  }
  return next
}

/** ₴ spent: positive is money out, negative is a refund. */
export const spentUAH = (op: SpendOp, rates: Rates | null) => -op.amount * (Object.values(CODES).includes(op.currency) ? rateToUAH(op.currency as Currency, rates) : 0)

export interface CategorySum {
  id: CategoryId
  sum: number
  ops: SpendOp[]
}

export interface MonthSpending {
  total: number
  /** the largest first */
  counted: CategorySum[]
  skipped: CategorySum[]
  /** operations in a currency without a rate: they are not in the sums */
  unpriced: number
}

/** `lastDay` cuts the month short, to compare it with one that is still going on. */
export function monthSpending(ops: SpendOp[], rules: SpendingRules | undefined, rates: Rates | null, month: string, lastDay = 31): MonthSpending {
  const sums = new Map<CategoryId, CategorySum>()
  let unpriced = 0
  for (const op of ops) {
    if (!op.date.startsWith(month) || Number(op.date.slice(8, 10)) > lastDay) continue
    const id = categoryOf(op, rules)
    const uah = spentUAH(op, rates)
    if (!uah && op.amount) unpriced++
    const entry = sums.get(id) ?? { id, sum: 0, ops: [] }
    entry.sum += uah
    entry.ops.push(op)
    sums.set(id, entry)
  }
  const list = [...sums.values()].sort((a, b) => b.sum - a.sum)
  const counted = list.filter((c) => !isSkipped(c.id))
  return { total: counted.reduce((s, c) => s + c.sum, 0), counted, skipped: list.filter((c) => isSkipped(c.id)), unpriced }
}

export function shiftMonth(month: string, by: number): string {
  const n = Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7)) - 1 + by
  return `${Math.floor(n / 12)}-${String((n % 12) + 1).padStart(2, '0')}`
}

const RECENT_MS = 89 * 86400_000

/** Accounts whose operations for this month are not all on this device. */
export function missingAccounts(mono: MonoSource, erste: ErsteSource, month: string): string[] {
  const first = `${month}-01`
  const day = (seconds: number) => rowDate({ id: '', amount: 0, time: seconds })
  const next = `${shiftMonth(month, 1)}-01`
  const fromMono = monoItems(mono.saved).filter(({ id }) => {
    const d = mono.data[id]
    if (d?.from == null) return true
    if (d.partial && day(d.partial.from) < next && day(d.partial.to) >= first) return true
    return day(d.from) >= first && (d.empty ?? 0) < EMPTY_LIMIT
  }).map((a) => `Mono ${a.label}`)
  const fromErste = erste.accounts.filter((a) => {
    const d = erste.data[a.hash]
    if (!d?.fetchedAt || !d.historyComplete) return true
    if (!d.recentOnly) return false
    const dates = accountTxs(a, d, new Set()).map((t) => t.date).filter(Boolean)
    const since = [new Date(d.fetchedAt - RECENT_MS).toISOString().slice(0, 10), ...dates].sort()[0]
    return since > first
  }).map(ersteName)
  return [...fromMono, ...fromErste]
}
