import { useEffect, useRef, useState, type ReactNode } from 'react'
import { newYear, sortedYears } from '../calc'
import { update, useData } from '../store'

/* ---------- toast ---------- */

let toastListener: ((msg: string) => void) | null = null
export const toast = (msg: string) => toastListener?.(msg)

export function Toaster() {
  const [msg, setMsg] = useState<string | null>(null)
  useEffect(() => {
    let t: ReturnType<typeof setTimeout>
    toastListener = (m) => {
      setMsg(m)
      clearTimeout(t)
      t = setTimeout(() => setMsg(null), 3500)
    }
    return () => {
      toastListener = null
      clearTimeout(t)
    }
  }, [])
  return msg ? <div className="toast" role="status">{msg}</div> : null
}

/* ---------- layout ---------- */

export function Page({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <main className="page">
      <header className="page-head">
        <h1>{title}</h1>
        {action}
      </header>
      {children}
    </main>
  )
}

export function Card({ title, aside, children, className = '' }: { title?: ReactNode; aside?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`card ${className}`}>
      {(title || aside) && (
        <div className="card-head">
          <h2>{title}</h2>
          {aside}
        </div>
      )}
      {children}
    </section>
  )
}

export function IconButton({ label, onClick, children }: { label: string; onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" className="icon-btn" aria-label={label} title={label} onClick={onClick}>
      {children}
    </button>
  )
}

/* ---------- bottom sheet ---------- */

export function Sheet({
  title, onClose, onSave, saveLabel = 'Готово', saveDisabled, children,
}: {
  title: string
  onClose: () => void
  onSave?: () => void
  saveLabel?: string
  saveDisabled?: boolean
  children: ReactNode
}) {
  const backdrop = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      document.body.style.overflow = prev
    }
  }, [])

  // iOS doesn't shrink the page when the keyboard opens, so a sheet pinned to the
  // bottom would end up under the keyboard.  Follow the visible area instead and
  // bring the field being typed into back in sight.
  useEffect(() => {
    const el = backdrop.current
    const vv = window.visualViewport
    if (!el) return
    const reveal = () => {
      const a = document.activeElement
      if (a instanceof HTMLElement && el.contains(a) && a.matches('input, textarea')) {
        a.scrollIntoView({ block: 'center', behavior: 'smooth' })
      }
    }
    let lastHeight = vv?.height ?? 0
    const fit = () => {
      if (!vv) return
      el.style.top = `${vv.offsetTop}px`
      el.style.height = `${vv.height}px`
      if (vv.height < lastHeight - 50) reveal() // the keyboard just slid in
      lastHeight = vv.height
    }
    let timer: ReturnType<typeof setTimeout>
    const onFocus = () => {
      clearTimeout(timer)
      timer = setTimeout(reveal, 350)
    }
    fit()
    vv?.addEventListener('resize', fit)
    vv?.addEventListener('scroll', fit)
    el.addEventListener('focusin', onFocus)
    return () => {
      clearTimeout(timer)
      vv?.removeEventListener('resize', fit)
      vv?.removeEventListener('scroll', fit)
      el.removeEventListener('focusin', onFocus)
    }
  }, [])

  return (
    <div className="sheet-backdrop" ref={backdrop} onClick={onClose}>
      <div className="sheet" role="dialog" aria-label={title} onClick={(e) => e.stopPropagation()}>
        <div className="sheet-head">
          <button type="button" className="link" onClick={onClose}>{onSave ? 'Отмена' : 'Закрыть'}</button>
          <h3>{title}</h3>
          {onSave ? (
            <button type="button" className="link strong" onClick={onSave} disabled={saveDisabled}>{saveLabel}</button>
          ) : <span className="link-spacer" />}
        </div>
        <div className="sheet-body">{children}</div>
      </div>
    </div>
  )
}

/** A destructive button that asks for a second tap instead of a browser dialog. */
export function ConfirmButton({ label, confirmLabel, onConfirm }: { label: string; confirmLabel: string; onConfirm: () => void }) {
  const [armed, setArmed] = useState(false)
  useEffect(() => {
    if (!armed) return
    const t = setTimeout(() => setArmed(false), 4000)
    return () => clearTimeout(t)
  }, [armed])
  return (
    <button type="button" className={`btn danger ${armed ? 'armed' : ''}`} onClick={() => (armed ? onConfirm() : setArmed(true))}>
      {armed ? confirmLabel : label}
    </button>
  )
}

/* ---------- inputs ---------- */

export function AmountField({
  value, onChange, placeholder = '0', allowNegative, invalid, suffix,
}: {
  value: string
  onChange: (s: string) => void
  placeholder?: string
  allowNegative?: boolean
  invalid?: boolean
  suffix?: string
}) {
  return (
    <div className={`amount-field ${invalid ? 'invalid' : ''}`}>
      {allowNegative && (
        // the iPhone decimal keypad has no minus key
        <button
          type="button"
          className="sign-btn"
          aria-label="Сменить знак"
          onClick={() => onChange(value.trim().startsWith('-') ? value.trim().slice(1) : '-' + value.trim())}
        >
          ±
        </button>
      )}
      <input
        inputMode="decimal"
        enterKeyHint="done"
        autoComplete="off"
        value={value}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
        onFocus={(e) => e.target.select()}
      />
      {suffix && <span className="suffix">{suffix}</span>}
    </div>
  )
}

export function Segmented<T extends string>({ options, value, onChange }: { options: { value: T; label: string }[]; value: T; onChange: (v: T) => void }) {
  return (
    <div className="segmented" role="radiogroup">
      {options.map((o) => (
        <button key={o.value} type="button" role="radio" aria-checked={o.value === value} className={o.value === value ? 'on' : ''} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  )
}

export function Check({ checked, onChange, label }: { checked: boolean; onChange: () => void; label: string }) {
  return (
    <button type="button" role="checkbox" aria-checked={checked} aria-label={label} className={`check ${checked ? 'on' : ''}`} onClick={onChange}>
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 12.5l4 4 8-9" /></svg>
    </button>
  )
}

/* ---------- year picker ---------- */

export function YearPicker({ year, onChange }: { year: number; onChange: (y: number) => void }) {
  const data = useData()
  const years = sortedYears(data)
  const addYear = () => {
    const last = years[years.length - 1]
    const next = last ? last.year + 1 : new Date().getFullYear()
    update((d) => {
      d.years[next] = newYear(next, last)
    })
    onChange(next)
    toast(`Добавлен ${next} год — ставки скопированы из ${last?.year ?? 'настроек'}`)
  }
  return (
    <div className="year-picker">
      {years.map((y) => (
        <button key={y.year} type="button" className={y.year === year ? 'on' : ''} onClick={() => onChange(y.year)}>
          {y.year}
        </button>
      ))}
      <button type="button" className="add" aria-label="Добавить год" onClick={addYear}>+</button>
    </div>
  )
}

/* ---------- icons ---------- */

const icon = (d: ReactNode) => (
  <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {d}
  </svg>
)
export const Icons = {
  home: icon(<><path d="M3 10.5 12 3l9 7.5" /><path d="M5 9.5V21h14V9.5" /></>),
  income: icon(<><path d="M12 3v14" /><path d="m6 11 6 6 6-6" /><path d="M4 21h16" /></>),
  taxes: icon(<><path d="M6 3h12v18l-3-2-3 2-3-2-3 2z" /><path d="M9 8h6M9 12h6" /></>),
  accounts: icon(<><rect x="3" y="6" width="18" height="13" rx="2" /><path d="M3 10h18" /><path d="M16 15h2" /></>),
  spending: icon(<><path d="M11 4a8.5 8.5 0 1 0 8.5 8.5H11z" /><path d="M15 3.5A8.5 8.5 0 0 1 20.5 9H15z" /></>),
  gear: icon(<><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" /></>),
  plus: icon(<path d="M12 5v14M5 12h14" />),
  refresh: icon(<><path d="M20 11a8 8 0 1 0-2.3 5.7" /><path d="M20 4v7h-7" /></>),
  trash: icon(<><path d="M4 7h16M10 11v6M14 11v6" /><path d="M6 7l1 13h10l1-13M9 7V4h6v3" /></>),
  chevron: <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true"><path d="m9 6 6 6-6 6" /></svg>,
}
