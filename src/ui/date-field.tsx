import {
  createContext,
  useContext,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
} from 'react'
import { CalendarDays, ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight } from 'lucide-react'
import { calendarRange, civilWeekday, shiftCivilDate, stepCalendar } from '../contracts'
import { notifyForm, Popover, useFormReset } from './popover'

export const ProfileTimezone = createContext<string | undefined>(undefined)
const display = (date: string) => date.split('-').reverse().join('/')
function parse(text: string) {
  const date = text.split('/').reverse().join('-')
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return ''
  const day = new Date(date + 'T00:00:00Z')
  return Number.isFinite(day.valueOf()) && day.toISOString().startsWith(date) ? date : ''
}
const full = new Intl.DateTimeFormat('fr-FR', { dateStyle: 'full', timeZone: 'UTC' })
const monthTitle = new Intl.DateTimeFormat('fr-FR', { month: 'long', year: 'numeric', timeZone: 'UTC' })
const weekdays = ['Lu', 'Ma', 'Me', 'Je', 'Ve', 'Sa', 'Di']
type Props = {
  name?: string
  'aria-label'?: string
  value?: string
  defaultValue?: string
  onValueChange?: (value: string) => void
  min?: string
  max?: string
  readOnly?: boolean
  required?: boolean
}
export function DateField({
  value,
  defaultValue = '',
  min = '0001-01-01',
  max = '9999-12-31',
  name,
  required,
  readOnly,
  onValueChange,
  ...label
}: Props) {
  const timezone = useContext(ProfileTimezone)
  const [picked, setPicked] = useState(defaultValue)
  const selected = value ?? picked
  const [draft, setDraft] = useState<{ base: string; text: string }>()
  const text = draft?.base === selected ? draft.text : display(selected)
  const input = useRef<HTMLInputElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const [cursor, setCursor] = useState('')
  const [today, setToday] = useState('')
  const focusDay = useRef<HTMLButtonElement>(null)
  const id = useId()
  const allowed = (date: string) => date >= min && date <= max
  const clamp = (date: string) => (date < min ? min : date > max ? max : date)
  const parsed = parse(text)
  const error = !text
    ? ''
    : !parsed
      ? 'Date invalide. Format : JJ/MM/AAAA.'
      : parsed < min
        ? `À partir du ${display(min)}.`
        : parsed > max
          ? `Au plus tard le ${display(max)}.`
          : ''
  useLayoutEffect(() => {
    input.current?.setCustomValidity(error)
  }, [error])
  useFormReset(input, () => {
    setDraft(undefined)
    setPicked(defaultValue)
    setCursor('')
  })
  function open() {
    const now = new Intl.DateTimeFormat('sv-SE', { timeZone: timezone }).format(new Date())
    setToday(now)
    setCursor(clamp(selected || now))
  }
  function commit(date: string) {
    setPicked(date)
    setDraft(undefined)
    setCursor('')
    onValueChange?.(date)
  }
  function choose(date: string) {
    trigger.current?.focus({ preventScroll: true })
    notifyForm(input.current!)
    commit(date)
  }
  useLayoutEffect(() => {
    if (!cursor) return
    focusDay.current?.focus({ preventScroll: true })
    focusDay.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [cursor])
  const first = cursor.slice(0, 7) + '-01'
  function move(direction: -1 | 1, year = false) {
    if (!year) return stepCalendar(cursor, 'month', direction)
    const next = Number(cursor.slice(0, 4)) + direction
    if (next < 1 || next > 9999) return null
    const date = String(next).padStart(4, '0') + cursor.slice(4)
    const end = calendarRange(date, 'month').to
    return date > end ? end : date
  }
  function key(e: KeyboardEvent) {
    const days: Record<string, number> = {
      ArrowLeft: -1,
      ArrowRight: 1,
      ArrowUp: -7,
      ArrowDown: 7,
      Home: 1 - civilWeekday(cursor),
      End: 7 - civilWeekday(cursor),
    }
    const offset = days[e.key]
    const date =
      offset !== undefined
        ? shiftCivilDate(cursor, offset)
        : e.key === 'PageUp'
          ? move(-1, e.shiftKey)
          : e.key === 'PageDown'
            ? move(1, e.shiftKey)
            : undefined
    if (date === undefined) return
    e.preventDefault()
    if (date) setCursor(clamp(date))
  }
  function nav(direction: -1 | 1, year = false) {
    const date = move(direction, year)
    const Icon = year
      ? direction === 1
        ? ChevronsRight
        : ChevronsLeft
      : direction === 1
        ? ChevronRight
        : ChevronLeft
    const title = year
      ? direction === 1
        ? 'Année suivante'
        : 'Année précédente'
      : direction === 1
        ? 'Mois suivant'
        : 'Mois précédent'
    return (
      <button
        type="button"
        aria-label={title}
        disabled={!date || clamp(date).slice(0, 7) === cursor.slice(0, 7)}
        onClick={() => date && setCursor(clamp(date))}
      >
        <Icon />
      </button>
    )
  }
  return (
    <span className="c-date">
      <input
        {...label}
        type="text"
        inputMode="numeric"
        autoComplete="off"
        ref={input}
        value={text}
        readOnly={readOnly}
        required={required}
        placeholder="JJ/MM/AAAA"
        maxLength={10}
        aria-keyshortcuts="ArrowDown"
        onFocus={(e) => e.target.select()}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' && !readOnly) {
            e.preventDefault()
            open()
          }
          if (e.key === 'Escape') setDraft(undefined)
        }}
        onBlur={(e) => {
          if (!e.target.form) setDraft(undefined)
        }}
        onChange={(e) => {
          const raw = e.target.value.replace(/\D/g, '').slice(0, 8)
          const next = [raw.slice(0, 2), raw.slice(2, 4), raw.slice(4)].filter(Boolean).join('/')
          const date = parse(next)
          if (allowed(date) || (!next && !required && !value)) commit(date)
          else setDraft({ base: selected, text: next })
        }}
      />
      {name && <input type="hidden" name={name} value={parsed} />}
      {!readOnly && (
        <button
          ref={trigger}
          className="c-open"
          type="button"
          aria-label="Ouvrir le calendrier"
          aria-expanded={!!cursor}
          aria-haspopup="dialog"
          aria-controls={cursor ? id : undefined}
          onClick={() => (cursor ? setCursor('') : open())}
        >
          <CalendarDays aria-hidden="true" />
        </button>
      )}
      {!!cursor && (
        <Popover calendar anchor={trigger} close={() => setCursor('')}>
          <div
            role="dialog"
            aria-label="Choisir une date"
            id={id}
            onKeyDown={(e) => {
              if (e.key !== 'Tab') return
              const buttons = e.currentTarget.querySelectorAll('button:not(:disabled):not([tabindex="-1"])')
              if (e.target === buttons[e.shiftKey ? 0 : buttons.length - 1]) {
                e.preventDefault()
                setCursor('')
                trigger.current?.focus()
              }
            }}
          >
            <div className="c-month">
              {nav(-1, true)}
              {nav(-1)}
              <strong aria-live="polite">{monthTitle.format(new Date(first))}</strong>
              {nav(1)}
              {nav(1, true)}
            </div>
            <div className="c-days" onKeyDown={key}>
              {weekdays.map((day) => (
                <span key={day} aria-hidden="true">
                  {day}
                </span>
              ))}
              {Array.from({ length: 42 }, (_, i) => {
                const date = shiftCivilDate(first, i + 1 - civilWeekday(first))
                if (!date) return <span key={i} />
                return (
                  <button
                    type="button"
                    key={date}
                    ref={date === cursor ? focusDay : null}
                    tabIndex={date === cursor ? 0 : -1}
                    disabled={!allowed(date)}
                    aria-label={full.format(new Date(date))}
                    aria-pressed={selected === date}
                    aria-current={date === today ? 'date' : undefined}
                    data-outside={date.slice(0, 7) !== first.slice(0, 7)}
                    onClick={() => choose(date)}
                  >
                    {Number(date.slice(8))}
                  </button>
                )
              })}
            </div>
            <div className="c-footer">
              <button type="button" disabled={!allowed(today)} onClick={() => choose(today)}>
                Aujourd’hui
              </button>
              {!required && name && !value && (
                <button type="button" onClick={() => choose('')}>
                  Effacer
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  setCursor('')
                  trigger.current?.focus()
                }}
              >
                Fermer
              </button>
            </div>
          </div>
        </Popover>
      )}
    </span>
  )
}
