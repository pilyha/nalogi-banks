/*
 * Monobank's personal API, read-only: the list of accounts and their statements.
 * Nothing else is passed on; in particular not /personal/webhook, which would
 * send the owner's operations to any address given to it.
 */

const STATEMENT = /^[/]mono[/]statement[/]([A-Za-z0-9_-]{8,64})[/]([0-9]{9,11})[/]([0-9]{9,11})$/
const MONO_API = 'https://api.monobank.ua'

interface ClientInfo {
  accounts?: { id: string; type: string; currencyCode: number; balance: number; creditLimit?: number; iban?: string; maskedPan?: string[] }[]
  jars?: { id: string; title?: string; currencyCode: number; balance: number }[]
}

export interface MonoAnswer {
  status: number
  body: unknown
}

/** Answers a /mono/... request, or returns null when the path is not one we pass on. */
export async function mono(method: string, path: string, token: string | undefined, api = MONO_API): Promise<MonoAnswer | null> {
  const statement = STATEMENT.exec(path)
  if (method !== 'GET' || (path !== '/mono/client-info' && !statement)) return null
  const key = token?.trim()
  if (!key) return { status: 500, body: { error: 'MONO_NOT_CONFIGURED', message: 'MONO_TOKEN is not set' } }

  const target = statement ? `/personal/statement/${statement[1]}/${statement[2]}/${statement[3]}` : '/personal/client-info'
  const res = await fetch(api + target, { headers: { 'X-Token': key } })
  const body = (await res.json().catch(() => null)) as unknown
  if (res.status === 429) return { status: 429, body: { error: 'MONO_RATE_LIMIT', message: 'one call a minute' } }
  if (res.status === 401 || res.status === 403) return { status: 502, body: { error: 'MONO_BAD_TOKEN', message: 'Monobank refused the token' } }
  if (!res.ok || body === null) {
    const text = (body as { errorDescription?: string } | null)?.errorDescription
    return { status: 502, body: { error: 'MONO_ERROR', message: text ?? `Monobank answered ${res.status}` } }
  }
  if (statement) return { status: 200, body }

  // only what the app shows: no name, permissions or webhook address
  const info = body as ClientInfo
  return {
    status: 200,
    body: {
      accounts: (info.accounts ?? []).map((a) => ({
        id: a.id, type: a.type, currencyCode: a.currencyCode, balance: a.balance, creditLimit: a.creditLimit ?? 0,
        iban: a.iban ?? null, last4: a.maskedPan?.[0]?.slice(-4) ?? null,
      })),
      jars: (info.jars ?? []).map((j) => ({ id: j.id, title: j.title ?? '', currencyCode: j.currencyCode, balance: j.balance })),
    },
  }
}
