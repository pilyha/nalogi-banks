// Checks the Excel import against real files, outside the browser.
// Usage: npx tsx tools/import-test.ts <old Налоги.xlsx> <reference.json from import_xlsx.py> <out-dir>
import { readFileSync, writeFileSync } from 'node:fs'
import { yearCalc } from '../src/calc'
import { buildWorkbook, loadExcelJS } from '../src/excel'
import { readWorkbook } from '../src/excelImport'
import { normalize } from '../src/store'
import type { AppData } from '../src/types'

const [oldXlsx, refJson, outDir] = process.argv.slice(2)
let failures = 0
const expect = (label: string, ok: boolean, detail = '') => {
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? ' — ' + detail : ''}`)
}
const amounts = (d: AppData) =>
  Object.fromEntries(Object.values(d.years).map((y) => [y.year, y.months.map((m) => m.entries.map((e) => e.amount))]))
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
const toBuf = (b: Buffer) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer

// 1. the original workbook gives the same data as the one-off Python migration
const ref = normalize(JSON.parse(readFileSync(refJson, 'utf8')))
const fromOld = await readWorkbook(toBuf(readFileSync(oldXlsx)))
writeFileSync(`${outDir}/from-old-xlsx.json`, JSON.stringify(fromOld, null, 1))
expect('old file: years', same(Object.keys(fromOld.years), Object.keys(ref.years)), Object.keys(fromOld.years).join(','))
expect('old file: payments per month', same(amounts(fromOld), amounts(ref)))
for (const y of Object.values(ref.years)) {
  const g = fromOld.years[y.year]
  expect(`old file ${y.year}: rates, ЕСВ, $`, same([g.enRate, g.milRate, g.esv, g.months.map((m) => m.usd)], [y.enRate, y.milRate, y.esv, y.months.map((m) => m.usd)]))
  expect(`old file ${y.year}: month-end balances`, same(g.monthEnd, y.monthEnd), JSON.stringify(g.monthEnd))
}
const acc = (d: AppData) => d.accounts.map((a) => [a.name, a.currency, a.balance])
expect('old file: accounts', same(acc(fromOld), acc(ref)), `${fromOld.accounts.length} accounts`)
expect('old file: rates from W cells', fromOld.rates?.usd.buy === ref.rates?.usd.buy && fromOld.rates?.pln.cross === ref.rates?.pln.cross)

// 2. the app's own book, edited "in Excel", brings the edits back
ref.years[2026].months[4].entries[0].note = 'зарплата'
const ExcelJS = await loadExcelJS()
const wb = new ExcelJS.Workbook()
await wb.xlsx.load(await buildWorkbook(ref))
const y26 = wb.getWorksheet('2026')
y26.getCell('B12').value = { formula: '100000+5000', result: 105000 } // November: two payments
y26.getCell('E12').value = 2500
y26.getCell('I5').value = 5708 // Q4 ЕСВ corrected
y26.getCell('L4').value = 'частично: ЕСВ' // Q3
y26.getCell('B33').value = 300000 // end of October
const acc2 = wb.getWorksheet('Счета')
acc2.getCell('C2').value = 12345 // first account's balance
acc2.getCell('A22').value = 'Новый счёт' // appended in the empty row after the list
acc2.getCell('B22').value = 'EUR'
acc2.getCell('C22').value = 50
const edited = await wb.xlsx.writeBuffer()
writeFileSync(`${outDir}/edited-in-excel.xlsx`, Buffer.from(edited))

const back = await readWorkbook(edited)
const b26 = back.years[2026]
expect('edited: November payments', same(b26.months[10].entries.map((e) => e.amount), [100000, 5000]))
expect('edited: November $', b26.months[10].usd === 2500)
expect('edited: Q4 ЕСВ', b26.esv[3] === 5708)
expect('edited: Q3 paid flags', b26.paid.esv[2] && !b26.paid.en[2] && !b26.paid.mil[2])
expect('edited: Q1 still paid', b26.paid.en[0] && b26.paid.esv[0] && b26.paid.mil[0])
expect('edited: October balance', b26.monthEnd[9] === 300000)
expect('edited: account balance', back.accounts[0].balance === 12345)
expect('edited: new account', same(acc(back).at(-1), ['Новый счёт', 'EUR', 50]), JSON.stringify(acc(back).at(-1)))
expect('unchanged month keeps its note', b26.months[4].entries[0].note === 'зарплата')
expect('other years untouched', same(amounts({ ...back, years: { 2025: back.years[2025] } }), amounts({ ...ref, years: { 2025: ref.years[2025] } })))

// 3. without the user's own taxes the year sheet keeps the layout of earlier versions
const plain = (await (async () => {
  const w = new ExcelJS.Workbook()
  await w.xlsx.load(await buildWorkbook(ref))
  return w
})()).getWorksheet('2026')
const heads = ['C1', 'D1', 'E1', 'G1', 'H1', 'I1', 'J1', 'K1', 'L1', 'D23', 'E23'].map((a) => plain.getCell(a).value)
expect('layout: same columns as before', same(heads, ['Военный 1%', 'ЕН 5%', '$', 'Налоги', 'ЕН', 'ЕСВ', 'Военный', 'Итого', 'Оплачено', 'Налоги', 'Ушло ≈']), JSON.stringify(heads))

// 4. the user's own taxes survive the book, with and without its hidden copy
const withOwn = structuredClone(ref)
const y = withOwn.years[2026]
y.extra = [
  { id: 'own1', name: 'Налог X', mode: 'percent', rate: 0.02, from: 1, amounts: [0, 0, 0, 0] },
  { id: 'own2', name: 'Патент', mode: 'fixed', rate: 0, from: 0, amounts: [100, 200, 300, 400] },
]
y.paid.own1 = [false, true, false, false]
y.paid.own2 = [true, false, true, false]
y.paid.en = [true, false, false, false]
y.paid.esv = [true, false, true, false]
y.paid.mil = [true, false, false, false]
y.paidMonth = [1, 2, 0, 1]
const ownBook = await buildWorkbook(withOwn)
writeFileSync(`${outDir}/own-taxes.xlsx`, Buffer.from(ownBook))
const calcOf = (d: AppData) => yearCalc(d.years[2026]).quarters.map((c) => Math.round(c.total * 100))

const viaBackup = (await readWorkbook(ownBook)).years[2026]
expect('own taxes: back with ids', same(viaBackup.extra, y.extra), JSON.stringify(viaBackup.extra))
expect('own taxes: paid flags', same(viaBackup.paid, y.paid), JSON.stringify(viaBackup.paid))
expect('own taxes: month of payment', same(viaBackup.paidMonth, y.paidMonth))

const wb4 = new ExcelJS.Workbook()
await wb4.xlsx.load(ownBook)
wb4.removeWorksheet(wb4.getWorksheet('_backup').id)
const s26 = wb4.getWorksheet('2026')
const row1 = Array.from({ length: 16 }, (_, i) => s26.getRow(1).getCell(i + 1).value)
expect('own taxes: columns', same(row1.slice(0, 6), ['Месяц', 'Получено ₴', 'Военный 1%', 'ЕН 5%', 'Налог X 2%', '$']), JSON.stringify(row1))
const fromExcel = await readWorkbook(await wb4.xlsx.writeBuffer())
const e26 = fromExcel.years[2026]
expect('own taxes from the sheets: names, modes, amounts',
  same(e26.extra.map((t) => [t.name, t.mode, t.rate, t.from, t.amounts]), y.extra.map((t) => [t.name, t.mode, t.rate, t.from, t.amounts])),
  JSON.stringify(e26.extra))
expect('own taxes from the sheets: paid flags', same(e26.extra.map((t) => e26.paid[t.id]), [y.paid.own1, y.paid.own2]) && same(e26.paid.esv, y.paid.esv))
expect('own taxes from the sheets: same totals', same(calcOf(fromExcel), calcOf(withOwn)), `${calcOf(fromExcel)} vs ${calcOf(withOwn)}`)
const sum26 = wb4.getWorksheet('Сводка')
const sRow = (sum26.getColumn(1).values as any[]).findIndex((v) => v === 2026)
const sTotal = sum26.getCell(`H${sRow}`).value
expect('summary: «Налоги всего» points at the year total', /'2026'!/.test(sTotal.formula) && Math.abs(sTotal.result - yearCalc(y).total) < 0.01, JSON.stringify(sTotal))

// 5. the original file has no place for own taxes: importing it keeps the app's
const oldAgain = (await readWorkbook(toBuf(readFileSync(oldXlsx)), withOwn)).years[2026]
expect('old file keeps the app\'s own taxes', same(oldAgain.extra, y.extra) && same(oldAgain.paid.own2, y.paid.own2), JSON.stringify(oldAgain.extra.map((t) => t.name)))

console.log(failures ? `${failures} failure(s)` : 'all import checks passed')
process.exit(failures ? 1 : 0)
