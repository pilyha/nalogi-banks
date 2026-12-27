import { useRef, useState } from 'react'
import { sortedYears } from '../calc'
import { XLSX_MIME, buildWorkbook } from '../excel'
import { readWorkbook } from '../excelImport'
import { KEY, normalize, nextVersion, replaceData, update, useData, isEmpty, hadSaveError } from '../store'
import type { AppData } from '../types'
import { disconnect, getConfig } from '../sync'
import { BankSettings } from './BankPanel'
import { ConfirmButton, Sheet, toast } from './common'
import { SyncSettings } from './SyncPanel'
import { refreshIfStale } from './useRates'

type ShareResult = 'shared' | 'downloaded' | 'cancelled' | 'needs-tap'

// iPadOS reports itself as a Mac, but with a touch screen
const isPhoneOrTablet = () =>
  /iPhone|iPad|iPod|Android/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)

/** Phones get the share sheet ("Сохранить в Файлы"); computers get a plain download. */
async function shareOrDownload(file: File): Promise<ShareResult> {
  if (isPhoneOrTablet() && navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: file.name })
      return 'shared'
    } catch (e: any) {
      if (e?.name === 'AbortError') return 'cancelled'
      // Safari drops the tap "permission" while the file is being built
      if (e?.name === 'NotAllowedError') return 'needs-tap'
      throw e
    }
  }
  const url = URL.createObjectURL(file)
  const a = document.createElement('a')
  a.href = url
  a.download = file.name
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 10000)
  return 'downloaded'
}

const stamp = () => {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

function summary(d: AppData) {
  const ys = sortedYears(d)
  return `${ys.length ? `${ys[0].year}–${ys[ys.length - 1].year}` : 'нет лет'}, счетов: ${d.accounts.length}`
}

const dateTimeText = (ms: number) =>
  new Date(ms).toLocaleString('ru-RU', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' })

interface Incoming {
  data: AppData
  /** when the file was last saved — the imported data counts as changed at that moment */
  fileTime: number
}

/**
 * Replace everything with imported data, but keep exchange rates if ours are newer.
 * The import is a new version for sync, while its content dates from the file's save time.
 */
function applyImport(current: AppData, { data, fileTime }: Incoming) {
  let next: AppData = { ...data, updatedAt: nextVersion(), editedAt: fileTime }
  if (current.rates && (!next.rates || current.rates.fetchedAt > next.rates.fetchedAt)) next = { ...next, rates: current.rates }
  // a file from before spending categories says nothing about them
  if (!next.spending && current.spending) next = { ...next, spending: current.spending }
  replaceData(next)
  refreshIfStale()
}

export function Settings({ onClose }: { onClose: () => void }) {
  const data = useData()
  const [busy, setBusy] = useState(false)
  const [pending, setPending] = useState<File | null>(null)
  const [incoming, setIncoming] = useState<Incoming | null>(null)
  const fileInput = useRef<HTMLInputElement>(null)

  const markBackup = () =>
    update(
      (d) => {
        d.lastBackupAt = Date.now()
      },
      { touch: false },
    )

  const deliver = async (file: File) => {
    const res = await shareOrDownload(file)
    if (res === 'needs-tap') setPending(file)
    else {
      setPending(null)
      if (res !== 'cancelled') {
        markBackup()
        toast(res === 'shared' ? 'Готово' : 'Файл скачан')
      }
    }
  }

  const exportExcel = async () => {
    setBusy(true)
    try {
      const buf = await buildWorkbook(data)
      await deliver(new File([buf], `Налоги ${stamp()}.xlsx`, { type: XLSX_MIME }))
    } catch (e: any) {
      toast('Не получилось: ' + (e?.message ?? e))
    } finally {
      setBusy(false)
    }
  }

  const exportJson = async () => {
    const json = JSON.stringify({ ...data, exportedAt: new Date().toISOString() }, null, 1)
    try {
      await deliver(new File([json], `Налоги ${stamp()}.json`, { type: 'application/json' }))
    } catch (e: any) {
      toast('Не получилось: ' + (e?.message ?? e))
    }
  }

  const onFile = async (file: File | undefined) => {
    if (!file) return
    setBusy(true)
    try {
      if (/\.xls$/i.test(file.name)) throw new Error('Старый формат .xls не поддерживается — в Excel: «Сохранить как» → «Книга Excel (.xlsx)»')
      const next = /\.json$/i.test(file.name) || file.type === 'application/json'
        ? normalize(JSON.parse(await file.text()))
        : await readWorkbook(await file.arrayBuffer(), data)
      const saved = next.exportedAt ? Date.parse(next.exportedAt) : NaN
      const item = { data: next, fileTime: Number.isFinite(saved) ? saved : file.lastModified || Date.now() }
      if (isEmpty(data)) {
        applyImport(data, item)
        toast(`Импортировано: ${summary(next)}`)
        onClose()
      } else setIncoming(item)
    } catch (e: any) {
      toast(e?.message ?? 'Не удалось прочитать файл')
    } finally {
      setBusy(false)
      if (fileInput.current) fileInput.current.value = ''
    }
  }

  const last = data.lastBackupAt ? new Date(data.lastBackupAt).toLocaleDateString('ru-RU') : 'ни разу'

  return (
    <Sheet title="Данные" onClose={onClose}>
      <SyncSettings />
      <BankSettings />

      <section className="group">
        <h4>Экспорт</h4>
        <button type="button" className="btn primary" onClick={exportExcel} disabled={busy}>
          {busy ? 'Готовлю…' : 'Выгрузить в Excel (по годам)'}
        </button>
        {pending && (
          <button type="button" className="btn primary" onClick={() => deliver(pending)}>
            Файл готов — сохранить / отправить
          </button>
        )}
        <p className="muted small">
          Книга: «Сводка», лист на каждый год, «Счета». Её можно править в Excel на компьютере — доходы, $, ЕСВ,
          «Оплачено» (да / нет / частично: ЕСВ), остатки, суммы и список счетов — и импортировать обратно.
        </p>
        <button type="button" className="btn" onClick={exportJson}>Резервная копия (JSON)</button>
        <p className="muted small">Последняя копия: {last}. Сохраняй файл в «Файлы» → iCloud Drive.</p>
      </section>

      <section className="group">
        <h4>Импорт</h4>
        <button type="button" className="btn" onClick={() => fileInput.current?.click()} disabled={busy}>
          Импортировать Excel или JSON
        </button>
        <p className="muted small">
          Подходит книга из приложения (в том числе с правками в Excel) или старый «Налоги.xlsx». Данные в приложении
          заменяются целиком — правь в одном месте за раз.
        </p>
        <input
          ref={fileInput}
          type="file"
          hidden
          accept=".json,.xlsx,application/json,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
          onChange={(e) => onFile(e.target.files?.[0])}
        />
        {incoming && (
          <div className="banner warn">
            <p>Заменить все текущие данные ({summary(data)}) данными из файла ({summary(incoming.data)})?</p>
            {(data.editedAt ?? 0) > incoming.fileTime && (
              <p className="bad">
                ⚠️ Здесь есть изменения новее этого файла: последняя правка {dateTimeText(data.editedAt!)}, файл сохранён{' '}
                {dateTimeText(incoming.fileTime)}. Они пропадут.
              </p>
            )}
            <div className="btn-row">
              <button type="button" className="btn" onClick={() => setIncoming(null)}>Отмена</button>
              <button
                type="button"
                className="btn primary"
                onClick={() => {
                  applyImport(data, incoming)
                  setIncoming(null)
                  toast('Данные заменены')
                  onClose()
                }}
              >
                Заменить
              </button>
            </div>
          </div>
        )}
      </section>

      <section className="group">
        <h4>Хранение</h4>
        <p className="small">
          {getConfig()
            ? 'Данные хранятся на этом устройстве и, зашифрованными, в твоём приватном репозитории на GitHub — оттуда их получат другие устройства.'
            : 'Все данные хранятся только на этом устройстве, никуда не отправляются. iOS может очистить данные сайта, если приложением долго не пользоваться, поэтому регулярно делай экспорт или включи синхронизацию.'}
        </p>
        {hadSaveError() && <p className="bad small">Не удалось сохранить последние изменения — память браузера недоступна.</p>}
        <ConfirmButton
          label="Стереть все данные"
          confirmLabel="Стереть безвозвратно? Нажми ещё раз"
          onConfirm={() => {
            // only our key: other sites on the same github.io origin share this storage
            localStorage.removeItem(KEY)
            disconnect()
            location.reload()
          }}
        />
      </section>
    </Sheet>
  )
}
