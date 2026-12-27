import { useState } from 'react'
import { dateTime } from '../format'
import { connect, disconnect, getConfig, resolveConflict, syncNow, useSync, type SyncState } from '../sync'
import { ConfirmButton } from './common'

const REPO_URL = 'https://github.com/new?name=nalogi-data&visibility=private'
const TOKEN_URL = 'https://github.com/settings/personal-access-tokens/new'

// data saved before versions existed carries version 0
const when = (t: number) => (t > 1e12 ? dateTime(t) : 'раньше')

export function syncLine(s: SyncState): string {
  switch (s.kind) {
    case 'off': return 'Синхронизация выключена'
    case 'idle': return s.at ? `Синхронизировано ${dateTime(s.at)}` : 'Синхронизация включена'
    case 'syncing': return 'Синхронизирую…'
    case 'offline': return 'Нет интернета — синхронизирую, когда появится'
    case 'error': return `Синхронизация: ${s.message}`
    case 'conflict': return 'Нужно выбрать, какие данные оставить'
  }
}

/** Shown when both devices changed the data since they last met. */
export function ConflictBanner() {
  const s = useSync()
  const [busy, setBusy] = useState(false)
  if (s.kind !== 'conflict') return null
  const choose = async (keep: 'local' | 'remote') => {
    setBusy(true)
    await resolveConflict(keep)
    setBusy(false)
  }
  return (
    <div className="banner warn">
      <p>
        <strong>Данные изменились и здесь, и на другом устройстве.</strong> Здесь последняя правка {when(s.localAt)}, на
        другом — {when(s.remoteAt)}. Какие оставить? Вторые пропадут (их можно заранее выгрузить в Excel).
      </p>
      <div className="btn-row">
        <button type="button" className="btn" disabled={busy} onClick={() => choose('local')}>С этого устройства</button>
        <button type="button" className="btn primary" disabled={busy} onClick={() => choose('remote')}>С другого</button>
      </div>
    </div>
  )
}

function ConnectForm() {
  const [repo, setRepo] = useState('')
  const [token, setToken] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const submit = async () => {
    setBusy(true)
    setError(null)
    try {
      await connect({ repo, token, password })
    } catch (e: any) {
      setError(e?.message ?? String(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <p className="small">
        Данные будут автоматически совпадать на телефоне и компьютере. Они хранятся в твоём приватном репозитории на GitHub,
        зашифрованные паролем, который знаешь только ты.
      </p>
      <details className="howto">
        <summary>Как получить репозиторий и токен (один раз)</summary>
        <ol className="small">
          <li>Заведи аккаунт GitHub и создай <a href={REPO_URL} target="_blank" rel="noreferrer">приватный репозиторий</a>: имя <b>nalogi-data</b>, видимость <b>Private</b>.</li>
          <li>Открой <a href={TOKEN_URL} target="_blank" rel="noreferrer">github.com → Fine-grained token</a>.</li>
          <li>Token name: <b>nalogi</b>. Expiration — например, 1 год.</li>
          <li>Repository access → <b>Only select repositories</b> → <b>nalogi-data</b>.</li>
          <li>Permissions → Repository permissions → <b>Contents: Read and write</b>.</li>
          <li><b>Generate token</b>, скопируй его и вставь ниже. На всех устройствах — тот же токен и тот же пароль.</li>
        </ol>
      </details>
      <label className="field">
        Репозиторий
        <input value={repo} onChange={(e) => setRepo(e.target.value)} placeholder="имя на GitHub/nalogi-data" autoCapitalize="off" autoCorrect="off" spellCheck={false} />
      </label>
      <label className="field">
        Токен GitHub
        <input type="password" value={token} onChange={(e) => setToken(e.target.value)} placeholder="github_pat_…" autoComplete="off" autoCapitalize="off" spellCheck={false} />
      </label>
      <label className="field">
        Пароль шифрования
        <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="минимум 8 символов" autoComplete="new-password" />
      </label>
      <p className="muted small">Запомни пароль: без него данные в GitHub не прочитать, и восстановить его нельзя.</p>
      {error && <p className="bad small">{error}</p>}
      <button type="button" className="btn primary" disabled={busy || !repo.trim() || !token.trim() || !password} onClick={submit}>
        {busy ? 'Подключаю…' : 'Включить синхронизацию'}
      </button>
    </>
  )
}

export function SyncSettings() {
  const s = useSync()
  const cfg = getConfig()
  return (
    <section className="group">
      <h4>Синхронизация</h4>
      {!cfg ? (
        <ConnectForm />
      ) : (
        <>
          <p className={`small ${s.kind === 'error' ? 'bad' : ''}`}>{syncLine(s)}</p>
          <p className="muted small">Репозиторий: {cfg.repo}</p>
          <ConflictBanner />
          <button type="button" className="btn" disabled={s.kind === 'syncing' || s.kind === 'conflict'} onClick={() => syncNow()}>
            Синхронизировать сейчас
          </button>
          <ConfirmButton label="Отключить синхронизацию на этом устройстве" confirmLabel="Отключить? Данные останутся. Нажми ещё раз" onConfirm={disconnect} />
        </>
      )}
    </section>
  )
}
