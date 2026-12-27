// Reconciles the app's calculations with the values Excel cached in the old
// workbook.  Usage: npm run verify -- <import.json> <expected.json>
import { readFileSync } from 'node:fs'
import { accountsTotal, quarterCalc, yearCalc } from '../src/calc'
import type { AppData } from '../src/types'

const [dataPath, expectedPath] = process.argv.slice(2)
const data: AppData = JSON.parse(readFileSync(dataPath, 'utf8'))
const expected = JSON.parse(readFileSync(expectedPath, 'utf8'))

let mismatches = 0
const near = (a: number, b: number) => Math.abs(a - b) < 0.01
function check(label: string, app: number, excel: number) {
  if (!near(app, excel)) {
    mismatches++
    console.log(`MISMATCH ${label}: app=${app.toFixed(2)} excel=${excel.toFixed(2)} diff=${(app - excel).toFixed(2)}`)
  }
}

for (const [year, exp] of Object.entries<any>(expected.years)) {
  const y = data.years[year]
  exp.quarters.forEach((eq: any, q: number) => {
    const c = quarterCalc(y, q)
    for (const k of ['en', 'esv', 'mil', 'total'] as const) check(`${year} Q${q + 1} ${k}`, c[k], eq[k])
    check(`${year} Q${q + 1} income`, c.income, exp.incomeQuarters[q])
  })
  const yc = yearCalc(y)
  for (const k of ['en', 'esv', 'mil', 'total'] as const) check(`${year} year ${k}`, yc[k], exp.yearRow[k])
  check(`${year} income`, yc.income, exp.incomeTotal)
}

const t = accountsTotal(data.accounts, data.rates)
check('accounts ₴', t.uah, expected.accounts.totalUAH)
check('accounts $', t.usd, expected.accounts.usd)
check('accounts €', t.eur, expected.accounts.eur)

console.log(mismatches ? `${mismatches} mismatch(es)` : 'all values match')
