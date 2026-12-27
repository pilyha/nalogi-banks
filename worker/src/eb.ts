/*
 * Enable Banking API client: signs every request with the application's RSA key.
 * Runs in a Cloudflare Worker (and in Node for tools/check), using only WebCrypto.
 */

export const EB_API = 'https://api.enablebanking.com'

let cached: { pem: string; key: CryptoKey } | null = null

function pemToDer(pem: string): ArrayBuffer {
  const body = pem.replace(/-----(BEGIN|END) PRIVATE KEY-----/g, '').replace(/[^A-Za-z0-9+/=]/g, '')
  const bin = atob(body)
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  return bytes.buffer
}

async function signingKey(pem: string): Promise<CryptoKey> {
  if (cached?.pem === pem) return cached.key
  const key = await crypto.subtle.importKey('pkcs8', pemToDer(pem), { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign'])
  cached = { pem, key }
  return key
}

function base64url(data: ArrayBuffer | string): string {
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : new Uint8Array(data)
  let bin = ''
  for (const b of bytes) bin += String.fromCharCode(b)
  return btoa(bin).replace(/=+$/, '').replace(/[+]/g, '-').replace(/[/]/g, '_')
}

/* signing with RSA is the costly part of a request, so a token is reused for most of its hour */
const TOKEN_LIFETIME = 3600
const TOKEN_RENEW_BEFORE = 300
let token: { appId: string; pem: string; value: Promise<string>; exp: number } | null = null

export function bearerToken(appId: string, pem: string): Promise<string> {
  const now = Math.floor(Date.now() / 1000)
  if (token && token.appId === appId && token.pem === pem && token.exp - TOKEN_RENEW_BEFORE > now) return token.value
  const value = makeJwt(appId, pem)
  token = { appId, pem, value, exp: now + TOKEN_LIFETIME }
  value.catch(() => {
    if (token?.value === value) token = null
  })
  return value
}

export async function makeJwt(appId: string, pem: string): Promise<string> {
  const iat = Math.floor(Date.now() / 1000)
  const head = base64url(JSON.stringify({ typ: 'JWT', alg: 'RS256', kid: appId }))
  const body = base64url(JSON.stringify({ iss: 'enablebanking.com', aud: 'api.enablebanking.com', iat, exp: iat + TOKEN_LIFETIME }))
  const signature = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', await signingKey(pem), new TextEncoder().encode(`${head}.${body}`))
  return `${head}.${body}.${base64url(signature)}`
}

export interface EbCredentials {
  appId: string
  privateKey: string
}

export async function ebFetch(
  creds: EbCredentials,
  method: 'GET' | 'POST',
  path: string,
  options: { query?: URLSearchParams; body?: unknown; psu?: Record<string, string> } = {},
): Promise<Response> {
  const url = new URL(EB_API + path)
  if (options.query) url.search = options.query.toString()
  const headers: Record<string, string> = {
    Authorization: `Bearer ${await bearerToken(creds.appId, creds.privateKey)}`,
    Accept: 'application/json',
    ...options.psu,
  }
  if (options.body !== undefined) headers['Content-Type'] = 'application/json'
  return fetch(url, { method, headers, body: options.body === undefined ? undefined : JSON.stringify(options.body) })
}
