import { useSyncExternalStore } from 'react'
import { STALE_MS, fetchMonoRates } from '../rates'
import { getData, update } from '../store'
import { toast } from './common'

let loading = false
const listeners = new Set<() => void>()
const emit = () => listeners.forEach((l) => l())

export async function refreshRates(silent = false) {
  if (loading) return
  loading = true
  emit()
  try {
    const rates = await fetchMonoRates()
    update(
      (d) => {
        d.rates = rates
      },
      { touch: false },
    )
    if (!silent) toast('Курс обновлён')
  } catch (e: any) {
    // keep the cached rates; only bother the user when they asked for it
    if (!silent) toast(navigator.onLine ? e.message || 'Не удалось загрузить курс' : 'Нет интернета — показан сохранённый курс')
  } finally {
    loading = false
    emit()
  }
}

export function refreshIfStale() {
  const r = getData().rates
  if (!r || r.source === 'excel' || Date.now() - r.fetchedAt > STALE_MS) refreshRates(true)
}

export function useRates() {
  const isLoading = useSyncExternalStore(
    (l) => {
      listeners.add(l)
      return () => listeners.delete(l)
    },
    () => loading,
  )
  return { loading: isLoading, refresh: () => refreshRates(false) }
}
