import { useSyncExternalStore } from 'react'
import { getData, subscribe as subscribeData, update } from '../store'
import type { Account } from '../types'
import { getBanks, subscribeBanks, useBanks, type BanksState, type ErsteAccount } from './erste'
import { getMono, monoItems, subscribeMono, useMono, type MonoState } from './mono'

/*
 * Which bank account stands behind which account of the app.
 *
 * A linked account takes its balance from the bank, so the totals count bank
 * money exactly once: a bank account that is not linked is shown but not added.
 * Links stay on this device, like the bank login itself.  The balance is written
 * without `touch`, like exchange rates: it is not an edit, so two devices that
 * both read the bank never end up in a sync conflict over it.
 */

const LINKS_KEY = 'nalogi-bank-links-v1'

export interface BankLink {
  /** the bank account's stable id */
  hash: string
  accountId: string
  /** the account as last seen: an Excel import gives accounts new ids */
  name: string
  currency: string
}

/** What the link logic needs to know about a bank account. */
export interface BankSide {
  hash: string
  currency: string
  balance: number | null
}

export interface Reconciled {
  links: BankLink[]
  changes: { accountId: string; balance: number }[]
}

/** Finds each link's account (by id, else by a unique name and currency) and the balances that differ from the bank. */
export function reconcile(links: BankLink[], accounts: Account[], bank: BankSide[]): Reconciled {
  const taken = new Set(links.filter((l) => accounts.some((a) => a.id === l.accountId)).map((l) => l.accountId))
  const next = links.map((link) => {
    let account = accounts.find((a) => a.id === link.accountId)
    if (!account) {
      const same = accounts.filter((a) => !taken.has(a.id) && a.name === link.name && a.currency === link.currency)
      if (same.length !== 1) return link
      account = same[0]
      taken.add(account.id)
    }
    if (account.id === link.accountId && account.name === link.name && account.currency === link.currency) return link
    return { ...link, accountId: account.id, name: account.name, currency: account.currency }
  })
  const changes: Reconciled['changes'] = []
  for (const link of next) {
    const account = accounts.find((a) => a.id === link.accountId)
    const side = bank.find((b) => b.hash === link.hash)
    if (!account || side?.balance == null || side.currency !== account.currency) continue
    if (account.balance !== side.balance) changes.push({ accountId: account.id, balance: side.balance })
  }
  return { links: next.some((l, i) => l !== links[i]) ? next : links, changes }
}

/* ---------- state ---------- */

function load(): BankLink[] {
  try {
    const list = JSON.parse(localStorage.getItem(LINKS_KEY) ?? '[]')
    return Array.isArray(list) ? list : []
  } catch {
    return []
  }
}

let links = load()
const listeners = new Set<() => void>()

function setLinks(next: BankLink[]) {
  if (next === links) return
  links = next
  try {
    localStorage.setItem(LINKS_KEY, JSON.stringify(links))
  } catch {
    /* storage unavailable: links live until the page closes */
  }
  listeners.forEach((l) => l())
}

export const useLinks = () =>
  useSyncExternalStore(
    (l) => {
      listeners.add(l)
      return () => listeners.delete(l)
    },
    () => links,
  )

/** Bank accounts this device is logged in to; without a login a linked account is an ordinary one again. */
export const bankAccounts = (b: BanksState): ErsteAccount[] => (b.settings && b.session ? b.session.accounts : [])

const monoAccounts = (b: BanksState, m: MonoState) => (b.settings ? monoItems(m.saved) : [])

const bankSides = (b: BanksState, m: MonoState): BankSide[] => [
  ...bankAccounts(b).map((a) => {
    const balance = b.data[a.hash]?.balance
    return { hash: a.hash, currency: balance?.currency || a.currency, balance: balance ? balance.amount : null }
  }),
  ...monoAccounts(b, m),
]

/** Ids of the app's accounts that a bank card on the Accounts tab already lists. */
export function useLinkedIds(): Set<string> {
  const [b, m, list] = [useBanks(), useMono(), useLinks()]
  const shown = new Set([...bankAccounts(b), ...monoAccounts(b, m)].map((a) => a.hash))
  return new Set(list.filter((l) => shown.has(l.hash)).map((l) => l.accountId))
}

function apply() {
  const result = reconcile(links, getData().accounts, bankSides(getBanks(), getMono()))
  setLinks(result.links)
  if (!result.changes.length) return
  update(
    (d) => {
      for (const { accountId, balance } of result.changes) {
        const account = d.accounts.find((a) => a.id === accountId)
        if (account) account.balance = balance
      }
    },
    { touch: false },
  )
}

/** One bank account stands behind one account of the app, and the other way round. */
export function link(bank: { hash: string }, account: Account) {
  const rest = links.filter((l) => l.hash !== bank.hash && l.accountId !== account.id)
  setLinks([...rest, { hash: bank.hash, accountId: account.id, name: account.name, currency: account.currency }])
  apply()
}

export const unlink = (hash: string) => setLinks(links.filter((l) => l.hash !== hash))

/** Keeps linked balances equal to the bank's after a refresh, a sync or an import. */
export function startLinks() {
  subscribeBanks(apply)
  subscribeMono(apply)
  subscribeData(apply)
  apply()
}
