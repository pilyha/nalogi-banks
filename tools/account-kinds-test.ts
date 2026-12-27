// Checks that an account's kind survives loading and Excel, outside the browser.
// Usage: npx tsx tools/account-kinds-test.ts
import { buildWorkbook, loadExcelJS } from '../src/excel'
import { readWorkbook } from '../src/excelImport'
import { normalize } from '../src/store'

let failures = 0
const same = (label: string, got: unknown, want: unknown) => {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${ok ? '' : ` — ${JSON.stringify(got)}, expected ${JSON.stringify(want)}`}`)
}

const data = normalize({
  app: 'nalogi', version: 1, years: {},
  accounts: [
    { id: 'a', name: 'Карта', currency: 'UAH', balance: 1 },
    { id: 'b', name: 'Сейф', currency: 'USD', balance: 2, kind: 'cash' },
    { id: 'c', name: 'Кошелёк', currency: 'USD', balance: 3, kind: 'crypto' },
    { id: 'd', name: 'Другое', currency: 'USD', balance: 4, kind: 'nonsense' },
  ],
})
const kinds = (d: typeof data) => d.accounts.map((a) => a.kind ?? 'bank')
const want = ['bank', 'cash', 'crypto', 'bank']
same('loading: known kinds kept, unknown dropped', kinds(data), want)

const book = await buildWorkbook(data)
same('Excel: kinds from the hidden copy', kinds(await readWorkbook(book)), want)
const wb = new (await loadExcelJS()).Workbook()
await wb.xlsx.load(book)
wb.removeWorksheet(wb.getWorksheet('_backup').id)
const bare = await wb.xlsx.writeBuffer()
same('Excel without the hidden copy: kinds from the app', kinds(await readWorkbook(bare, data)), want)
same('Excel on an empty device: ordinary accounts', kinds(await readWorkbook(bare)), ['bank', 'bank', 'bank', 'bank'])

console.log(failures ? `${failures} failure(s)` : 'all account kind checks passed')
process.exit(failures ? 1 : 0)
