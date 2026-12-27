import { MONTHS, monthEndRows, monthIncome, quarterCalc, rateToUAH, sortedYears, unpaidTaxes, yearCalc, yearTaxes } from './calc'
import type { AppData, YearData } from './types'

// ExcelJS is ~1 MB, so it is loaded only when a file is exported or imported.
export async function loadExcelJS() {
  const mod: any = await import('exceljs')
  return mod.default ?? mod
}

const MONEY = '#,##0.00'
const INT = '#,##0'
export const BACKUP_SHEET = '_backup'
export const BACKUP_MARK = 'nalogi-backup-v1'
const CHUNK = 30000 // an Excel cell holds at most 32 767 characters

const pct = (r: number) => `${Math.round(r * 10000) / 100}%`
const ref = (year: number, cell: string) => `'${year}'!${cell}`

type Cell = any
type Sheet = any

function header(ws: Sheet, cells: Record<string, string>) {
  for (const [addr, text] of Object.entries(cells)) {
    const c: Cell = ws.getCell(addr)
    c.value = text
    c.font = { bold: true }
    c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEDEDF2' } }
  }
}

function formula(ws: Sheet, addr: string, f: string, result: number, fmt = MONEY) {
  const c: Cell = ws.getCell(addr)
  c.value = { formula: f, result: Math.round(result * 1e6) / 1e6 }
  c.numFmt = fmt
}

function num(ws: Sheet, addr: string, v: number | null | undefined, fmt = MONEY) {
  if (v == null) return
  const c: Cell = ws.getCell(addr)
  c.value = v
  c.numFmt = fmt
}

function paidText(y: YearData, q: number): string {
  const c = quarterCalc(y, q)
  const due = yearTaxes(y).filter((t) => c.byTax[t.id] > 0.005)
  if (!due.length) return ''
  const paid = due.filter((t) => y.paid[t.id]?.[q])
  if (paid.length === due.length) return 'да'
  if (!paid.length) return 'нет'
  return 'частично: ' + paid.map((t) => t.short).join(', ')
}

/** 1 -> A, 27 -> AA */
export function colName(n: number): string {
  let s = ''
  for (let k = n; k > 0; k = Math.floor((k - 1) / 26)) s = String.fromCharCode(65 + ((k - 1) % 26)) + s
  return s
}

/** Where the year sheet keeps things, for formulas on other sheets. */
interface YearCells {
  income: string
  usd: string
  /** per tax id: its yearly total */
  tax: Record<string, string>
  total: string
}

/*
 * Year sheet: A month, B income, then one column per percent tax (военный, ЕН, the user's own),
 * then $; after a gap the quarter table: label, one column per tax, Итого, Оплачено.
 * Without the user's own taxes this is exactly the layout of earlier versions.
 */
function yearSheet(wb: any, data: AppData, y: YearData): YearCells {
  const ws = wb.addWorksheet(String(y.year), { views: [{ state: 'frozen', ySplit: 1 }] })
  const all = yearTaxes(y)
  const byId = new Map(all.map((t) => [t.id, t]))
  const monthly = ['mil', 'en', ...y.extra.filter((t) => t.mode === 'percent').map((t) => t.id)].map((id) => byId.get(id)!)
  const monthlyCol = new Map(monthly.map((t, i) => [t.id, colName(3 + i)]))
  const usdCol = colName(3 + monthly.length)
  const labelN = 3 + monthly.length + 2
  const label = colName(labelN)
  const summary = ['en', 'esv', 'mil', ...y.extra.map((t) => t.id)].map((id) => byId.get(id)!)
  const taxCol = new Map(summary.map((t, i) => [t.id, colName(labelN + 1 + i)]))
  const totalCol = colName(labelN + 1 + summary.length)
  const paidCol = colName(labelN + 2 + summary.length)
  const firstTax = taxCol.get('en')!
  const lastTax = taxCol.get(summary[summary.length - 1].id)!

  ws.columns = [
    12, 15, ...monthly.map(() => 13), 10, 3, 12, ...summary.map(() => 13), 14, 16,
  ].map((width) => ({ width }))
  header(ws, {
    A1: 'Месяц',
    B1: 'Получено ₴',
    ...Object.fromEntries(monthly.map((t) => [`${monthlyCol.get(t.id)}1`, `${t.id === 'mil' ? 'Военный' : t.short} ${pct(t.rate)}`])),
    [`${usdCol}1`]: '$',
    [`${label}1`]: 'Налоги',
    ...Object.fromEntries(summary.map((t) => [`${taxCol.get(t.id)}1`, t.id === 'mil' ? 'Военный' : t.short])),
    [`${totalCol}1`]: 'Итого',
    [`${paidCol}1`]: 'Оплачено',
  })

  y.months.forEach((m, i) => {
    const r = i + 2
    const income = monthIncome(m)
    ws.getCell(`A${r}`).value = MONTHS[i]
    if (m.entries.length > 1) formula(ws, `B${r}`, m.entries.map((e) => e.amount).join('+'), income)
    else if (m.entries.length === 1) num(ws, `B${r}`, income)
    // a tax that starts mid-year leaves the months before it empty
    for (const t of monthly) if (i >= t.from * 3) formula(ws, `${monthlyCol.get(t.id)}${r}`, `B${r}*${t.rate}`, income * t.rate)
    num(ws, `${usdCol}${r}`, m.usd, INT)
  })

  const yc = yearCalc(y)
  yc.quarters.forEach((c, q) => {
    const r = q + 2
    const a = q * 3 + 2
    const b = a + 2
    ws.getCell(`${label}${r}`).value = `${q + 1} квартал`
    for (const t of summary) {
      const col = taxCol.get(t.id)!
      if (t.mode === 'percent') formula(ws, `${col}${r}`, `SUM(${monthlyCol.get(t.id)}${a}:${monthlyCol.get(t.id)}${b})`, c.byTax[t.id])
      else num(ws, `${col}${r}`, c.byTax[t.id])
    }
    formula(ws, `${totalCol}${r}`, `SUM(${firstTax}${r}:${lastTax}${r})`, c.total)
    ws.getCell(`${paidCol}${r}`).value = paidText(y, q)
  })
  ws.getCell(`${label}6`).value = 'Итого'
  ws.getCell(`${label}6`).font = { bold: true }
  for (const [col, v] of [...summary.map((t) => [taxCol.get(t.id)!, yc.byTax[t.id]] as const), [totalCol, yc.total] as const]) {
    formula(ws, `${col}6`, `SUM(${col}2:${col}5)`, v)
    ws.getCell(`${col}6`).font = { bold: true }
  }

  header(ws, { A15: 'Доход', B15: '₴', [`${usdCol}15`]: '$' })
  yc.quarters.forEach((c, q) => {
    const r = q + 16
    const a = q * 3 + 2
    ws.getCell(`A${r}`).value = `${q + 1} квартал`
    formula(ws, `B${r}`, `SUM(B${a}:B${a + 2})`, c.income)
    formula(ws, `${usdCol}${r}`, `SUM(${usdCol}${a}:${usdCol}${a + 2})`, c.usd, INT)
  })
  ws.getCell('A20').value = 'Всего'
  ws.getCell('A20').font = { bold: true }
  formula(ws, 'B20', 'SUM(B16:B19)', yc.income)
  formula(ws, `${usdCol}20`, `SUM(${usdCol}16:${usdCol}19)`, yc.usd, INT)
  ws.getCell('B20').font = { bold: true }

  // month-end balances: B = balance, C = change, D = taxes paid that month, E = previous + income − taxes − balance
  header(ws, { A23: 'Остаток на конец месяца', B23: 'Остаток ₴', C23: 'Изменение', D23: 'Налоги', E23: 'Ушло ≈' })
  const rows = new Map(monthEndRows(data).map((r) => [`${r.year}-${r.month}`, r]))
  y.monthEnd.forEach((bal, i) => {
    const r = i + 24
    ws.getCell(`A${r}`).value = MONTHS[i]
    if (bal == null) return
    num(ws, `B${r}`, bal, INT)
    const row = rows.get(`${y.year}-${i}`)
    if (row?.taxes) num(ws, `D${r}`, Math.round(row.taxes * 100) / 100)
    if (!row || row.change == null || row.spent == null) return
    const prev = i === 0 ? ref(y.year - 1, 'B35') : `B${r - 1}`
    formula(ws, `C${r}`, `B${r}-${prev}`, row.change, INT)
    formula(ws, `E${r}`, `${prev}+B${i + 2}-D${r}-B${r}`, row.spent, INT)
  })
  return {
    income: 'B20',
    usd: `${usdCol}20`,
    tax: Object.fromEntries(summary.map((t) => [t.id, `${taxCol.get(t.id)}6`])),
    total: `${totalCol}6`,
  }
}

function summarySheet(ws: Sheet, data: AppData, years: YearData[], cells: Map<number, YearCells>) {
  // a column for the user's own taxes only when some year has them
  const others = years.some((y) => y.extra.length)
  const [cIncome, cUsd, cEn, cEsv, cMil, cOther, cTotal, cUnpaid] = others
    ? ['B', 'C', 'D', 'E', 'F', 'G', 'H', 'I']
    : ['B', 'C', 'D', 'E', 'F', '', 'G', 'H']
  ws.columns = [8, 15, 11, 13, 12, 12, ...(others ? [12] : []), 14, 15].map((width) => ({ width }))
  header(ws, {
    A1: 'Год', [`${cIncome}1`]: 'Доход ₴', [`${cUsd}1`]: 'Доход $', [`${cEn}1`]: 'ЕН', [`${cEsv}1`]: 'ЕСВ', [`${cMil}1`]: 'Военный',
    ...(others ? { [`${cOther}1`]: 'Другие налоги' } : {}),
    [`${cTotal}1`]: 'Налоги всего', [`${cUnpaid}1`]: 'Не оплачено',
  })
  const unpaid = unpaidTaxes(data)
  const otherSum = (y: YearData, yc: ReturnType<typeof yearCalc>) => y.extra.reduce((a, t) => a + yc.byTax[t.id], 0)
  years.forEach((y, i) => {
    const r = i + 2
    const yc = yearCalc(y)
    const at = cells.get(y.year)!
    ws.getCell(`A${r}`).value = y.year
    formula(ws, `${cIncome}${r}`, ref(y.year, at.income), yc.income)
    formula(ws, `${cUsd}${r}`, ref(y.year, at.usd), yc.usd, INT)
    formula(ws, `${cEn}${r}`, ref(y.year, at.tax.en), yc.en)
    formula(ws, `${cEsv}${r}`, ref(y.year, at.tax.esv), yc.esv)
    formula(ws, `${cMil}${r}`, ref(y.year, at.tax.mil), yc.mil)
    if (others) {
      if (y.extra.length) formula(ws, `${cOther}${r}`, y.extra.map((t) => ref(y.year, at.tax[t.id])).join('+'), otherSum(y, yc))
      else num(ws, `${cOther}${r}`, 0)
    }
    formula(ws, `${cTotal}${r}`, ref(y.year, at.total), yc.total)
    num(ws, `${cUnpaid}${r}`, unpaid.filter((u) => u.year === y.year).reduce((a, u) => a + u.amount, 0))
  })
  const t = years.length + 2
  const all = years.map((y) => ({ y, yc: yearCalc(y) }))
  const total = (k: 'income' | 'usd' | 'en' | 'esv' | 'mil' | 'total') => all.reduce((a, x) => a + x.yc[k], 0)
  const totals: [string, number][] = [
    [cIncome, total('income')], [cUsd, total('usd')], [cEn, total('en')], [cEsv, total('esv')], [cMil, total('mil')],
    ...(others ? [[cOther, all.reduce((a, x) => a + otherSum(x.y, x.yc), 0)] as [string, number]] : []),
    [cTotal, total('total')], [cUnpaid, unpaid.reduce((a, u) => a + u.amount, 0)],
  ]
  ws.getCell(`A${t}`).value = 'Всего'
  ws.getCell(`A${t}`).font = { bold: true }
  for (const [col, result] of totals) {
    formula(ws, `${col}${t}`, `SUM(${col}2:${col}${t - 1})`, result, col === cUsd ? INT : MONEY)
    ws.getCell(`${col}${t}`).font = { bold: true }
  }
}

function accountsSheet(wb: any, data: AppData) {
  const ws = wb.addWorksheet('Счета', { views: [{ state: 'frozen', ySplit: 1 }] })
  ws.columns = [24, 8, 13, 10, 15, 3, 16, 11].map((width) => ({ width }))
  header(ws, { A1: 'Счёт', B1: 'Валюта', C1: 'Сумма', D1: 'Курс', E1: 'В гривне', G1: 'Курсы Монобанка', H1: '' })
  const r = data.rates
  const rateRows: [string, number | undefined, string][] = [
    ['USD покупка', r?.usd.buy, 'H2'], ['USD продажа', r?.usd.sell, 'H3'],
    ['EUR покупка', r?.eur.buy, 'H4'], ['EUR продажа', r?.eur.sell, 'H5'], ['PLN кросс', r?.pln.cross, 'H6'],
  ]
  rateRows.forEach(([label, v, addr], i) => {
    ws.getCell(`G${i + 2}`).value = label
    num(ws, addr, v ?? 0, '0.0000')
  })
  if (r) {
    ws.getCell('G7').value = 'Дата курса'
    const c = ws.getCell('H7')
    c.value = new Date(r.date * 1000)
    c.numFmt = 'dd.mm.yyyy hh:mm'
  }
  ws.getColumn('H').width = 17
  const rateCell: Record<string, string> = { USD: '$H$2', EUR: '$H$4', PLN: '$H$6' }

  data.accounts.forEach((a, i) => {
    const row = i + 2
    ws.getCell(`A${row}`).value = a.name
    ws.getCell(`B${row}`).value = a.currency
    num(ws, `C${row}`, a.balance)
    const rate = rateToUAH(a.currency, r)
    if (a.currency === 'UAH') num(ws, `D${row}`, 1, '0.0000')
    else formula(ws, `D${row}`, rateCell[a.currency], rate, '0.0000')
    formula(ws, `E${row}`, `C${row}*D${row}`, a.balance * rate)
  })
  const last = data.accounts.length + 1
  const t = last + 2
  const totalUah = data.accounts.reduce((s, a) => s + a.balance * rateToUAH(a.currency, r), 0)
  const rows: [string, string, number][] = [
    ['Итого в гривне', `SUM(E2:E${Math.max(2, last)})`, totalUah],
    ['Пересчёт в долларах', `E${t}/$H$3`, r ? totalUah / r.usd.sell : 0],
    ['Пересчёт в евро', `E${t}/$H$5`, r ? totalUah / r.eur.sell : 0],
  ]
  rows.forEach(([label, f, v], i) => {
    ws.getCell(`A${t + i}`).value = label
    ws.getCell(`A${t + i}`).font = { bold: true }
    formula(ws, `E${t + i}`, f, v)
    ws.getCell(`E${t + i}`).font = { bold: true }
  })
}

/** The whole workbook: summary, one sheet per year, accounts, plus a hidden copy of the data for re-import. */
export async function buildWorkbook(data: AppData): Promise<ArrayBuffer> {
  const ExcelJS = await loadExcelJS()
  const wb = new ExcelJS.Workbook()
  wb.creator = 'Налоги'
  wb.created = new Date()
  wb.modified = new Date()
  wb.calcProperties = { fullCalcOnLoad: true }

  const years = sortedYears(data)
  // the summary comes first in the book but needs to know where each year sheet keeps its totals
  const summary = wb.addWorksheet('Сводка', { views: [{ state: 'frozen', ySplit: 1 }] })
  const cells = new Map(years.map((y) => [y.year, yearSheet(wb, data, y)]))
  summarySheet(summary, data, years, cells)
  accountsSheet(wb, data)

  const backup = wb.addWorksheet(BACKUP_SHEET, { state: 'veryHidden' })
  const json = JSON.stringify({ ...data, exportedAt: new Date().toISOString() })
  backup.getCell('A1').value = BACKUP_MARK
  for (let i = 0; i * CHUNK < json.length; i++) backup.getCell(`A${i + 2}`).value = json.slice(i * CHUNK, (i + 1) * CHUNK)

  const thisYear = years.findIndex((y) => y.year === new Date().getFullYear())
  wb.views = [{ activeTab: thisYear >= 0 ? thisYear + 1 : 0, x: 0, y: 0, width: 20000, height: 12000 }]
  return wb.xlsx.writeBuffer()
}

export const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
