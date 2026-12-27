// Builds the Excel export from a data file and reads it back, outside the browser.
// Usage: npx tsx tools/export-test.ts <data.json> <out.xlsx>
import { readFileSync, writeFileSync } from 'node:fs'
import { buildWorkbook } from '../src/excel'
import { readWorkbook } from '../src/excelImport'
import { normalize } from '../src/store'

const [src, out] = process.argv.slice(2)
const data = normalize(JSON.parse(readFileSync(src, 'utf8')))
const buf = await buildWorkbook(data)
writeFileSync(out, Buffer.from(buf))
const back = await readWorkbook(buf, data)

// ids are regenerated for accounts; everything a person sees must survive
const IGNORED = /^\.accounts\.\d+\.id$|^\.exportedAt$|^\.updatedAt$/
const diffs: string[] = []
const walk = (a: any, b: any, path = ''): void => {
  if (IGNORED.test(path) || JSON.stringify(a) === JSON.stringify(b)) return
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) walk(a[k], b[k], `${path}.${k}`)
    return
  }
  diffs.push(`${path}: ${JSON.stringify(a)} -> ${JSON.stringify(b)}`)
}
walk(data, back)
console.log(`wrote ${out} (${buf.byteLength} bytes)`)
console.log(diffs.length ? `round trip lost data:\n${diffs.slice(0, 20).join('\n')}` : 'round trip: nothing lost')
