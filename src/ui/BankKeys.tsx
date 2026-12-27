import { useEffect, useState, type ReactNode } from 'react'
import { appAddress, call } from '../banks/erste'
import { connectMono } from '../banks/mono'
import { ConfirmButton } from './common'

/*
 * Bank keys typed into the app.  They go straight to the Worker (worker/src/keys.ts),
 * which keeps them; nothing is stored on the device and the Worker never sends them back.
 */

/** Where the Worker has a key from: typed in the app, or set as a secret in Cloudflare. */
type From = 'app' | 'cloudflare' | null
export interface BankKeys {
  mono: From
  erste: From
}

/** Which keys the Worker has; null until it answers. */
export function useBankKeys(enabled: boolean): [BankKeys | null, () => void] {
  const [keys, setKeys] = useState<BankKeys | null>(null)
  const [turn, setTurn] = useState(0)
  useEffect(() => {
    if (!enabled) return setKeys(null)
    let current = true
    call<BankKeys>('/keys').then((k) => current && setKeys(k), () => {})
    return () => {
      current = false
    }
  }, [enabled, turn])
  return [keys, () => setTurn((n) => n + 1)]
}

function useSave(onDone: () => void) {
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)
  const save = async (task: () => Promise<void>) => {
    setBusy(true)
    setProblem(null)
    setSaved(false)
    try {
      await task()
      setSaved(true)
      onDone()
    } catch (e) {
      setProblem(e instanceof Error ? e.message : String(e))
    }
    setBusy(false)
  }
  return { busy, problem, saved, save }
}

export function MonoKeyForm({ onDone }: { onDone: () => void }) {
  const [token, setToken] = useState('')
  const { busy, problem, saved, save } = useSave(onDone)
  const submit = () => save(async () => {
    const failure = await connectMono(token.trim())
    if (failure) throw new Error(failure)
    setToken('')
  })
  return (
    <form onSubmit={(e) => { e.preventDefault(); void submit() }}>
      <ol className="small">
        <li>Открой <a href="https://api.monobank.ua/" target="_blank" rel="noreferrer">api.monobank.ua</a> и войди через приложение Mono.</li>
        <li>Нажми кнопку создания токена, скопируй его и вставь сюда.</li>
      </ol>
      <label className="field">
        Токен Mono
        <input type="password" value={token} onChange={(e) => setToken(e.target.value)} autoComplete="off" autoCapitalize="off" autoCorrect="off" spellCheck={false} />
      </label>
      <button type="submit" className="btn primary" disabled={busy || !token.trim()}>{busy ? 'Проверяю…' : 'Сохранить и подключить'}</button>
      {saved && <p className="muted small">Сохранено в Cloudflare.</p>}
      {problem && <p className="bad small">{problem}</p>}
    </form>
  )
}

/** Enable Banking names the key file after the application: "<id>.pem". */
const idFromFile = (name: string) => /[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/i.exec(name)?.[0] ?? ''

export function ErsteKeyForm({ onDone }: { onDone: () => void }) {
  const [appId, setAppId] = useState('')
  const [file, setFile] = useState<File | null>(null)
  const { busy, problem, saved, save } = useSave(onDone)
  const submit = () => save(async () => {
    await call('/keys/erste', { appId, privateKey: await file!.text() })
  })
  return (
    <form onSubmit={(e) => { e.preventDefault(); void submit() }}>
      <details className="howto">
        <summary>Как получить ключ (один раз, удобнее с компьютера)</summary>
        <ol className="small">
          <li>Войди на <a href="https://enablebanking.com/sign-in/" target="_blank" rel="noreferrer">enablebanking.com</a> по своей почте: придёт письмо со ссылкой.</li>
          <li>Applications → новое приложение, среда <b>Production</b>.</li>
          <li>Ключ: <b>Generate in the browser</b>. Скачается файл .pem, сохрани его в надёжном месте.</li>
          <li>Redirect URL: <b style={{ overflowWrap: 'anywhere' }}>{appAddress()}</b></li>
          <li>Нажми <b>Activate by linking accounts</b>, выбери Erste Bank Polska и войди в банк. Видны будут только счета, которые ты здесь привяжешь.</li>
        </ol>
      </details>
      <label className="field">
        Файл ключа (.pem)
        <input
          type="file"
          onChange={(e) => {
            const chosen = e.target.files?.[0] ?? null
            setFile(chosen)
            if (chosen && idFromFile(chosen.name)) setAppId(idFromFile(chosen.name))
          }}
        />
      </label>
      <label className="field">
        Номер приложения (Application ID)
        <input value={appId} onChange={(e) => setAppId(e.target.value)} placeholder="обычно подставится из имени файла" autoComplete="off" autoCapitalize="off" autoCorrect="off" spellCheck={false} />
      </label>
      <button type="submit" className="btn primary" disabled={busy || !file || !appId.trim()}>{busy ? 'Проверяю…' : 'Сохранить ключ'}</button>
      {saved && <p className="muted small">Сохранено в Cloudflare.</p>}
      {problem && <p className="bad small">{problem}</p>}
    </form>
  )
}

/** Replacing or removing a key that is already there. */
export function KeyChange({ bank, name, from, reload, children }: { bank: keyof BankKeys; name: string; from: From; reload: () => void; children: ReactNode }) {
  const { problem, save } = useSave(reload)
  return (
    <details className="howto">
      <summary>Заменить {name}</summary>
      <p className="muted small">Сейчас он хранится в Cloudflare. Посмотреть его нельзя, только заменить.</p>
      {children}
      {from === 'app' && (
        <ConfirmButton label={`Удалить ${name}`} confirmLabel={`Удалить ${name} из Cloudflare? Нажми ещё раз`} onConfirm={() => save(() => call('/keys/remove', { bank }))} />
      )}
      {problem && <p className="bad small">{problem}</p>}
    </details>
  )
}
