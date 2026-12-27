import { MONTHS, newYear, quarterCalc, uid } from './calc'
import { BACKUP_MARK, BACKUP_SHEET, colName, loadExcelJS } from './excel'
import { parseAmount } from './format'
import { normalize } from './store'
import type { Account, AppData, Currency, IncomeEntry, Rates, TaxKind, YearData } from './types'

/*
 * Reads the visible sheets of a workbook, so edits made in Excel come through.
 * Two layouts are understood:
 *  - the book the app exports (year sheets, «Счета», month-end table at A23);
 *  - the original «Налоги.xlsx» (accounts in N:P of a year sheet, month-end
 *    balances as label/value pairs in column Q, rates in W).
 * Year sheets share the columns: A month, B income, C/D taxes, E (or D) dollars, I ЕСВ.
 */

type Sheet = any

/* ---------- cell values ---------- */

const isFormula = (v: any) => v && typeof v === 'object' && ('formula' in v || 'sharedFormula' in v)

function text(v: any): string {
  if (v == null) return ''
  if (typeof v === 'string') return v.trim()
  if (typeof v === 'number') return String(v)
  if (v.richText) return v.richText.map((t: any) => t.text).join('').trim()
  if (isFormula(v)) return text(v.result)
  if (v.text) return String(v.text).trim()
  return ''
}

/** Evaluates plain arithmetic like "5708/3" or " 30962 + 32181" — never anything else. */
export function evalArithmetic(src: string): number | null {
  const s = src.replace(/\s+/g, '').replace(/,/g, '.')
  if (!/^[-+*/().\d]+$/.test(s)) return null
  let i = 0
  const num = (): number => {
    if (s[i] === '(') {
      i++
      const v = expr()
      if (s[i++] !== ')') throw new Error()
      return v
    }
    if (s[i] === '-') {
      i++
      return -num()
    }
    const m = /^\d+(\.\d+)?/.exec(s.slice(i))
    if (!m) throw new Error()
    i += m[0].length
    return parseFloat(m[0])
  }
  const term = (): number => {
    let v = num()
    while (s[i] === '*' || s[i] === '/') v = s[i++] === '*' ? v * num() : v / num()
    return v
  }
  const expr = (): number => {
    let v = term()
    while (s[i] === '+' || s[i] === '-') v = s[i++] === '+' ? v + term() : v - term()
    return v
  }
  try {
    const v = expr()
    return i === s.length && Number.isFinite(v) ? v : null
  } catch {
    return null
  }
}

function num(v: any): number | null {
  if (v == null || v === '') return null
  if (typeof v === 'number') return Number.isFinite(v) ? v : null
  if (typeof v === 'string') {
    const n = parseAmount(v)
    return Number.isNaN(n) ? null : n
  }
  if (isFormula(v)) {
    if (typeof v.result === 'number') return v.result
    return v.formula ? evalArithmetic(v.formula) : null
  }
  if (v.richText) return num(text(v))
  return null
}

const formulaOf = (v: any): string => (isFormula(v) ? String(v.formula ?? v.sharedFormula ?? '') : '')

/** "=135077+55950" -> [135077, 55950]; anything else -> its value as one payment. */
function payments(v: any): number[] {
  const f = formulaOf(v).replace(/\s+/g, '')
  if (/^\d+(\.\d+)?(\+\d+(\.\d+)?)*$/.test(f)) return f.split('+').map(Number).filter((n) => n !== 0)
  const n = num(v)
  return n ? [n] : []
}

const pct = (s: string) => {
  const m = /(\d+(?:[.,]\d+)?)\s*%/.exec(s)
  return m ? parseFloat(m[1].replace(',', '.')) / 100 : null
}

const MONTH_STEMS: [number, RegExp][] = [
  [0, /январ/], [1, /феврал/], [2, /март/], [3, /апрел/], [4, /ма[йя]/], [5, /июн/],
  [6, /июл/], [7, /август/], [8, /сентябр/], [9, /октябр/], [10, /ноябр/], [11, /декабр/],
]
const monthFromLabel = (label: string) => MONTH_STEMS.find(([, re]) => re.test(label.toLowerCase()))?.[0] ?? null

/* ---------- year sheets ---------- */

interface ParsedYear {
  year: YearData
  hasPaid: boolean
  /** month-end balances in the old layout may belong to earlier years */
  legacyBalances: { month: number; value: number }[][]
}

function isYearSheet(ws: Sheet) {
  return /^\d{4}$/.test(ws.name) && /^(месяц|month)$/i.test(text(ws.getCell('A1').value)) && monthFromLabel(text(ws.getCell('A2').value)) === 0
}

/** «ЕН», «5% ЕН», «Единый налог» -> en; «Военный», «ВС» -> mil; «ЕСВ» -> esv; anything else is the user's own tax. */
function standardId(name: string): TaxKind | null {
  const s = name.trim().toLowerCase()
  if (/^(ен|единый)/.test(s)) return 'en'
  if (/^есв/.test(s)) return 'esv'
  if (/^(вс|воен)/.test(s)) return 'mil'
  return null
}

const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()

/** Header of a per-month tax column: «1% Военный», «ЕН 5%», «Налог 2,5%», or just 0.05 in the oldest sheets. */
function percentHeader(v: any): { name: string; rate: number } | null {
  if (typeof v === 'number') return v > 0 && v < 1 ? { name: 'ЕН', rate: v } : null
  const s = text(v)
  const rate = pct(s)
  if (rate == null) return null
  return { name: s.replace(/\d+(?:[.,]\d+)?\s*%/, '').trim() || 'ЕН', rate }
}

/*
 * The columns are found by their headers, so the original file (2022–2024: C = ЕН rate, D = $;
 * 2025+: C = военный, D = ЕН, E = $), books exported by any version of the app, and books with
 * the user's own taxes all read the same way.  The quarter table starts at the column whose
 * second row says «1 квартал»; its tax columns run up to «Итого».
 */
function parseYearSheet(ws: Sheet, prior?: YearData): ParsedYear {
  const cell = (a: string) => ws.getCell(a).value
  const y = newYear(Number(ws.name))
  const lastCol = Math.min(Math.max(ws.columnCount || 0, 12), 40)
  const head = (c: number) => cell(`${colName(c)}1`)

  let label = 0
  for (let c = 3; c <= lastCol && !label; c++) if (/^1\s*квартал/i.test(text(cell(`${colName(c)}2`)))) label = c
  const end = label || lastCol + 1
  let usdCol = 0
  const monthly: { name: string; rate: number; col: number }[] = []
  for (let c = 3; c < end; c++) {
    if (text(head(c)) === '$') {
      if (!usdCol) usdCol = c
      continue
    }
    const h = percentHeader(head(c))
    if (h) monthly.push({ ...h, col: c })
  }

  // the quarter table: one column per tax up to «Итого», then «Оплачено» somewhere after
  const summary: { name: string; col: number }[] = []
  let paidCol = 0
  if (label) {
    let c = label + 1
    for (; c <= lastCol; c++) {
      const h = text(head(c))
      if (!h || /^итого/i.test(h)) break
      summary.push({ name: h, col: c })
    }
    for (; c <= lastCol && !paidCol; c++) if (/оплач/i.test(text(head(c)))) paidCol = c
  }

  const findMonthly = (name: string) => {
    const id = standardId(name)
    return monthly.find((m) => (id ? standardId(m.name) === id : sameName(m.name, name)))
  }
  y.enRate = findMonthly('ЕН')?.rate ?? 0.05
  y.milRate = findMonthly('Военный')?.rate ?? 0
  const esv = summary.find((s) => standardId(s.name) === 'esv')
  y.esv = [2, 3, 4, 5].map((r) => (esv ? num(cell(`${colName(esv.col)}${r}`)) ?? 0 : 0))

  // the user's own taxes: percent ones have a per-month column, fixed ones only quarter amounts
  const own = [
    ...summary.filter((s) => !standardId(s.name)).map((s) => s.name),
    ...monthly.filter((m) => !standardId(m.name) && !summary.some((s) => sameName(s.name, m.name))).map((m) => m.name),
  ]
  y.extra = own.map((name) => {
    const m = findMonthly(name)
    const col = summary.find((s) => sameName(s.name, name))?.col
    // a tax that starts mid-year has empty month cells before its first quarter
    const first = m ? MONTHS.findIndex((_, i) => cell(`${colName(m.col)}${i + 2}`) != null) : -1
    return {
      id: prior?.extra.find((t) => sameName(t.name, name))?.id ?? uid(),
      name,
      mode: m ? 'percent' : 'fixed',
      rate: m?.rate ?? 0,
      from: first > 0 ? Math.floor(first / 3) : 0,
      amounts: [2, 3, 4, 5].map((r) => (!m && col ? num(cell(`${colName(col)}${r}`)) ?? 0 : 0)),
    }
  })
  for (const t of y.extra) y.paid[t.id] = [false, false, false, false]

  y.months = y.months.map((_, m) => ({
    entries: payments(cell(`B${m + 2}`)).map((amount) => ({ id: uid(), amount })),
    usd: usdCol ? num(cell(`${colName(usdCol)}${m + 2}`)) : null,
  }))

  // «да», «нет» or «частично: ЕСВ, ВС» — about the taxes the quarter has; a tax with nothing
  // to pay that quarter keeps its previous mark
  const hasPaid = paidCol > 0
  if (hasPaid) {
    const ids = ['en', 'esv', 'mil', ...y.extra.map((t) => t.id)]
    for (let q = 0; q < 4; q++) {
      const c = quarterCalc(y, q)
      const s = text(cell(`${colName(paidCol)}${q + 2}`)).toLowerCase()
      const listed = s.startsWith('частично') ? s.replace(/^частично\s*:?/, '').split(',').map((x) => x.trim()).filter(Boolean) : []
      for (const id of ids) {
        if (!(c.byTax[id] > 0.005)) {
          y.paid[id][q] = Boolean(prior?.paid[id]?.[q])
          continue
        }
        const extraTax = y.extra.find((t) => t.id === id)
        y.paid[id][q] = s === 'да' || listed.some((n) => (extraTax ? sameName(n, extraTax.name) : standardId(n) === id))
      }
    }
  }

  const legacyBalances: ParsedYear['legacyBalances'] = []
  if (/остаток/i.test(text(cell('A23')))) {
    // the app's layout: months in A24:A35, balances in B
    y.monthEnd = y.monthEnd.map((_, m) => num(cell(`B${m + 24}`)))
  } else {
    // the old layout: "Остаток на конец месяца …" in Q, the value right below;
    // the list may restart with the previous year's months
    let prev = 13
    for (let r = 1; r <= ws.rowCount; r++) {
      const label = text(cell(`Q${r}`))
      if (!/остаток/i.test(label)) continue
      const m = monthFromLabel(label)
      const value = num(cell(`Q${r + 1}`))
      if (m == null || value == null) continue
      if (m <= prev) legacyBalances.push([])
      legacyBalances[legacyBalances.length - 1].push({ month: m, value })
      prev = m
    }
  }
  return { year: y, hasPaid, legacyBalances }
}

/* ---------- accounts and rates ---------- */

const CURRENCIES: Currency[] = ['UAH', 'USD', 'EUR', 'PLN']

function accountsFromSheet(ws: Sheet): Account[] {
  const out: Account[] = []
  for (let r = 2; r <= ws.rowCount; r++) {
    const name = text(ws.getCell(`A${r}`).value)
    if (!name || /^(итого|пересч)/i.test(name)) break
    const cur = text(ws.getCell(`B${r}`).value).toUpperCase() as Currency
    out.push({ id: uid(), name, currency: CURRENCIES.includes(cur) ? cur : 'UAH', balance: num(ws.getCell(`C${r}`).value) ?? 0 })
  }
  return out
}

/** Old layout: name in N, amount in O, and P = O × the rate cell, which tells the currency. */
function legacyAccounts(ws: Sheet): Account[] {
  const out: Account[] = []
  for (let r = 2; r <= 40; r++) {
    const name = text(ws.getCell(`N${r}`).value)
    const p = ws.getCell(`P${r}`).value
    if (!name || p == null) continue
    const f = formulaOf(p)
    const currency: Currency = /\*W[23]\b/.test(f) ? 'USD' : /\*W[67]\b/.test(f) ? 'EUR' : /\*W1[01]\b/.test(f) ? 'PLN' : 'UAH'
    out.push({ id: uid(), name: name.replace(/\s+/g, ' '), currency, balance: num(ws.getCell(`O${r}`).value) ?? 0 })
  }
  return out
}

function ratesFrom(get: (a: string) => number | null, cells: [string, string, string, string, string]): Rates | null {
  const [ub, us, eb, es, pc] = cells.map(get)
  if (!ub || !us || !eb || !es || !pc) return null
  return { usd: { buy: ub, sell: us }, eur: { buy: eb, sell: es }, pln: { cross: pc }, date: 0, fetchedAt: 0, source: 'excel' }
}

/* ---------- hidden copy ---------- */

function readBackup(wb: any): AppData | null {
  const ws = wb.getWorksheet(BACKUP_SHEET)
  if (!ws || ws.getCell('A1').value !== BACKUP_MARK) return null
  let json = ''
  for (let r = 2; ; r++) {
    const v = ws.getCell(`A${r}`).value
    if (typeof v !== 'string') break
    json += v
  }
  try {
    return normalize(JSON.parse(json))
  } catch {
    return null
  }
}

/** Keep payment notes and ids from the hidden copy when Excel left that month's amounts unchanged. */
function keepNotes(entries: IncomeEntry[], before: IncomeEntry[] | undefined): IncomeEntry[] {
  if (!before || before.length !== entries.length) return entries
  return entries.every((e, i) => Math.abs(e.amount - before[i].amount) < 0.005) ? before : entries
}

/** The sheet doesn't show an account's kind: take it from the hidden copy, else from the app, by name and currency. */
function keepKinds(accounts: Account[], ...known: (Account[] | undefined)[]): Account[] {
  return accounts.map((a) => {
    for (const list of known) {
      const before = list?.find((b) => b.name === a.name && b.currency === a.currency)
      if (before) return before.kind ? { ...a, kind: before.kind } : a
    }
    return a
  })
}

/* ---------- entry point ---------- */

/**
 * Builds app data from a workbook.  `current` supplies what Excel doesn't carry
 * (paid flags for the old layout, the last backup date).
 */
export async function readWorkbook(buf: ArrayBuffer, current?: AppData): Promise<AppData> {
  const ExcelJS = await loadExcelJS()
  const wb = new ExcelJS.Workbook()
  await wb.xlsx.load(buf)

  const sheets: Sheet[] = wb.worksheets.filter(isYearSheet)
  if (!sheets.length) {
    throw new Error(`В файле нет листов-годов (например «2026» со столбцами «${MONTHS[0]}…» в A). Нужна книга из приложения или старый «Налоги.xlsx».`)
  }
  const backup = readBackup(wb)
  // what the app knew about a year before: the book's hidden copy, else the current data
  const priorOf = (year: number) => backup?.years[year] ?? current?.years[year]
  const parsed = sheets.map((ws) => parseYearSheet(ws, priorOf(Number(ws.name)))).sort((a, b) => a.year.year - b.year.year)

  const years: Record<string, YearData> = {}
  for (const p of parsed) years[p.year.year] = p.year

  // old layout: month-end runs, the last one belongs to the sheet's own year
  for (const p of parsed) {
    p.legacyBalances.slice().reverse().forEach((run, back) => {
      const target = years[p.year.year - back]
      if (target) for (const { month, value } of run) target.monthEnd[month] = value
    })
  }

  const now = new Date()
  const nowQ = now.getFullYear() * 4 + Math.floor(now.getMonth() / 3)
  for (const p of parsed) {
    const y = p.year
    const prior = priorOf(y.year)
    y.months = y.months.map((m, i) => ({ ...m, entries: keepNotes(m.entries, backup?.years[y.year]?.months[i].entries) }))
    if (!p.hasPaid) {
      // the old file has no place for the app's own taxes: keep them
      if (!y.extra.length && prior?.extra.length) y.extra = prior.extra.map((t) => ({ ...t, amounts: [...t.amounts] }))
      // nor paid marks: keep the app's, otherwise assume everything before the last finished quarter is paid
      for (const id of ['en', 'esv', 'mil', ...y.extra.map((t) => t.id)]) {
        const before = prior?.paid[id]
        y.paid[id] = before ? [...before] : [0, 1, 2, 3].map((q) => y.year * 4 + q < nowQ - 1)
      }
    }
    // Excel doesn't show the month the taxes were paid in
    if (prior) y.paidMonth = [...prior.paidMonth]
  }

  const accountsSheet = wb.getWorksheet('Счета')
  let accounts: Account[]
  let fileRates: Rates | null
  if (accountsSheet && /^сч[её]т$/i.test(text(accountsSheet.getCell('A1').value))) {
    accounts = accountsFromSheet(accountsSheet)
    fileRates = ratesFrom((a) => num(accountsSheet.getCell(a).value), ['H2', 'H3', 'H4', 'H5', 'H6'])
  } else {
    const latest = [...sheets].sort((a, b) => Number(b.name) - Number(a.name)).find((ws) => legacyAccounts(ws).length)
    accounts = latest ? legacyAccounts(latest) : []
    fileRates = latest ? ratesFrom((a) => num(latest.getCell(a).value), ['W25', 'W26', 'W40', 'W41', 'W33']) : null
  }

  return normalize({
    app: 'nalogi',
    version: 1,
    // Excel stamps the save time into the file; more reliable than the phone's file date
    exportedAt: wb.modified instanceof Date ? wb.modified.toISOString() : undefined,
    lastBackupAt: current?.lastBackupAt,
    years,
    accounts: keepKinds(accounts, backup?.accounts, current?.accounts),
    rates: current?.rates ?? backup?.rates ?? fileRates,
    spending: current?.spending,
  })
}
