import {
  Children,
  isValidElement,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react'
import { Check, ChevronDown } from 'lucide-react'
import { notifyForm, Popover, useFormReset } from './popover'

type ChoiceProps = { value: string; disabled?: boolean; children: ReactNode }
export function Choice({ children }: ChoiceProps) {
  return <>{children}</>
}

type Props = {
  children: ReactNode
  name?: string
  required?: boolean
  disabled?: boolean
  value?: string
  defaultValue?: string
  onValueChange?: (value: string) => void
  'aria-label'?: string
  'aria-labelledby'?: string
}
const normalize = (s: string) =>
  s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replaceAll('œ', 'oe').replaceAll('æ', 'ae')

export function Select({
  children,
  name,
  required,
  disabled,
  value,
  defaultValue,
  onValueChange,
  ...label
}: Props) {
  const options = Children.toArray(children).flatMap((child) => {
    if (!isValidElement<ChoiceProps>(child) || child.type !== Choice) return []
    const { value, disabled, children } = child.props
    return [{ value, disabled, label: Children.toArray(children).join('') }]
  })
  const first = options.find((o) => !o.disabled)
  const [picked, setPicked] = useState(defaultValue)
  const current = options.find((o) => o.value === (value ?? picked)) ?? first
  const [active, setActive] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [invalid, setInvalid] = useState(false)
  const open = active !== null
  const id = useId()
  const trigger = useRef<HTMLButtonElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const typed = useRef({ at: 0, text: '' })
  const term = normalize(query)
  const shown = term ? options.filter((o) => normalize(o.label).includes(term)) : options
  const available = shown.filter((o) => !o.disabled)
  const activeId = id + '-' + shown.findIndex((o) => o.value === active)
  function close() {
    setActive(null)
    setQuery('')
  }
  useFormReset(trigger, () => {
    close()
    setPicked(defaultValue)
    setInvalid(false)
  })
  useLayoutEffect(() => {
    if (open) (search.current ?? trigger.current)?.focus({ preventScroll: true })
  }, [open])
  useLayoutEffect(() => {
    if (open) document.getElementById(activeId)?.scrollIntoView({ block: 'nearest' })
  }, [activeId, open])
  function show() {
    setActive((current?.disabled ? first : current)?.value ?? '')
  }
  function choose(next: string) {
    setPicked(next)
    setInvalid(false)
    close()
    trigger.current!.focus({ preventScroll: true })
    if (next === current?.value) return
    notifyForm(trigger.current!)
    onValueChange?.(next)
  }
  function keys(e: KeyboardEvent) {
    if (e.key === 'Tab') {
      if (open) {
        trigger.current?.focus({ preventScroll: true })
        close()
      }
      return
    }
    if (e.metaKey || e.altKey || e.ctrlKey) return
    const index = available.findIndex((o) => o.value === active)
    if (e.key === 'Enter' || (e.key === ' ' && e.target !== search.current)) {
      e.preventDefault()
      if (!open) show()
      else if (index >= 0) choose(available[index]!.value)
      return
    }
    if (['Home', 'End', 'ArrowDown', 'ArrowUp'].includes(e.key)) {
      e.preventDefault()
      if (!open) {
        show()
        return
      }
      const next =
        e.key === 'Home'
          ? 0
          : e.key === 'End'
            ? available.length - 1
            : index + (e.key === 'ArrowDown' ? 1 : -1)
      setActive(available[Math.max(0, Math.min(next, available.length - 1))]?.value ?? '')
    } else if (e.key.length === 1 && e.target !== search.current) {
      e.preventDefault()
      const at = Date.now(),
        text = (at - typed.current.at < 700 ? typed.current.text : '') + normalize(e.key)
      typed.current = { at, text }
      const found = available.find((o) => normalize(o.label).startsWith(text))
      if (found) setActive(found.value)
    }
  }
  return (
    <span className="c-select">
      <button
        type="button"
        className="c-trigger"
        role="combobox"
        {...label}
        ref={trigger}
        disabled={disabled}
        aria-required={required}
        aria-invalid={invalid || undefined}
        aria-expanded={open}
        aria-haspopup="listbox"
        aria-controls={open ? id : undefined}
        aria-activedescendant={open && available.length ? activeId : undefined}
        data-value={current?.value ?? ''}
        onKeyDown={keys}
        onClick={() => (open ? close() : show())}
      >
        <span>{current?.label}</span>
        <ChevronDown aria-hidden="true" />
      </button>
      {name && <input type="hidden" disabled={disabled} name={name} value={current?.value ?? ''} />}
      {required && !current?.value && (
        <input
          className="c-validation"
          tabIndex={-1}
          aria-hidden="true"
          required
          disabled={disabled}
          onInvalid={(e) => {
            e.preventDefault()
            setInvalid(true)
            trigger.current?.focus()
          }}
        />
      )}
      {invalid && <small role="alert">Choisissez une option.</small>}
      {open && (
        <Popover anchor={trigger} close={close}>
          {options.length > 10 && (
            <input
              ref={search}
              type="search"
              aria-label="Filtrer les options"
              aria-controls={id}
              aria-activedescendant={available.length ? activeId : undefined}
              onInput={(e) => e.stopPropagation()}
              placeholder="Rechercher…"
              value={query}
              onKeyDown={keys}
              onChange={(e) => {
                const term = e.target.value
                setQuery(term)
                setActive(
                  options.find((o) => !o.disabled && normalize(o.label).includes(normalize(term)))?.value ??
                    '',
                )
              }}
            />
          )}
          <div
            role="listbox"
            id={id}
            aria-label={trigger.current?.labels?.[0]?.innerText || label['aria-label'] || 'Options'}
          >
            {shown.map((option, i) => (
              <div
                key={option.value}
                id={id + '-' + i}
                role="option"
                tabIndex={-1}
                aria-disabled={!!option.disabled}
                aria-selected={current?.value === option.value}
                data-active={active === option.value}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  if (!option.disabled) choose(option.value)
                }}
              >
                <span>{option.label}</span>
                {current?.value === option.value && <Check aria-hidden="true" />}
              </div>
            ))}
            {!shown.length && <p role="status">Aucun résultat</p>}
          </div>
        </Popover>
      )}
    </span>
  )
}
