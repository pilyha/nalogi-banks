/*
 * Serves the Worker's handler on localhost, for trying the app against it
 * without Cloudflare.  Reads the key from the file; the app secret is random
 * for each run unless APP_SECRET is set.
 *
 *   npx tsx worker/test/serve.ts <key.pem> [port]
 */
import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import { basename } from 'node:path'
import { randomBytes, webcrypto } from 'node:crypto'
import worker from '../src/index'

if (!globalThis.crypto) Object.assign(globalThis, { crypto: webcrypto })

const keyPath = process.argv[2]
if (!keyPath) throw new Error('usage: npx tsx worker/test/serve.ts <key.pem> [port]')
const port = Number(process.argv[3] ?? 8787)
const secret = process.env.APP_SECRET || randomBytes(24).toString('hex')
const env = {
  EB_APP_ID: basename(keyPath).replace(/[.]pem$/i, ''),
  EB_PRIVATE_KEY: readFileSync(keyPath, 'utf8'),
  APP_SECRET: secret,
  ALLOWED_ORIGINS: 'http://localhost:5173',
}

createServer(async (req, res) => {
  const chunks: Buffer[] = []
  for await (const chunk of req) chunks.push(chunk as Buffer)
  const headers = new Headers()
  for (const [name, value] of Object.entries(req.headers)) if (typeof value === 'string') headers.set(name, value)
  const method = req.method ?? 'GET'
  const request = new Request(`http://localhost:${port}${req.url}`, {
    method,
    headers,
    body: ['GET', 'HEAD', 'OPTIONS'].includes(method) ? undefined : Buffer.concat(chunks),
  })
  const response = await worker.fetch(request, env)
  res.writeHead(response.status, Object.fromEntries(response.headers))
  res.end(Buffer.from(await response.arrayBuffer()))
}).listen(port, () => {
  console.log(`worker on http://localhost:${port}`)
  console.log(`app secret for this run: ${secret}`)
})
