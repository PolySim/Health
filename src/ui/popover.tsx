import { autoUpdate, computePosition, flip, offset, shift, size } from '@floating-ui/dom'
import { useEffect, useLayoutEffect, useRef, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'

export function useFormReset(ref: RefObject<HTMLButtonElement | HTMLInputElement | null>, reset: () => void) {
  useEffect(() => {
    const form = ref.current?.form
    form?.addEventListener('reset', reset)
    return () => form?.removeEventListener('reset', reset)
  }, [ref, reset])
}

// Custom changes must invalidate previews just like typing in a form field.
export function notifyForm(control: HTMLElement) {
  control.dispatchEvent(new Event('input', { bubbles: true }))
}

export function Popover({
  anchor,
  close,
  children,
  calendar = false,
}: {
  anchor: RefObject<HTMLElement | null>
  close: () => void
  children: ReactNode
  calendar?: boolean
}) {
  const panel = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const el = panel.current!,
      target = anchor.current!
    let mounted = true
    const stop = autoUpdate(target, el, () => {
      void computePosition(target, el, {
        strategy: 'fixed',
        placement: calendar ? 'bottom-end' : 'bottom-start',
        middleware: [
          offset(6),
          flip({ padding: 8 }),
          shift({ padding: 8, crossAxis: calendar }),
          size({
            padding: 8,
            apply({ availableHeight, rects }) {
              el.style.setProperty('--room', `${Math.max(0, availableHeight)}px`)
              el.style.setProperty('--anchor', `${rects.reference.width}px`)
            },
          }),
        ],
      }).then(({ x, y }) => {
        if (mounted) Object.assign(el.style, { left: `${x}px`, top: `${y}px`, opacity: '1' })
      })
    })
    return () => {
      mounted = false
      stop()
    }
  }, [anchor, calendar])
  useEffect(() => {
    function outside(event: Event) {
      const target = event.target as Node
      if (!anchor.current?.contains(target) && !panel.current?.contains(target)) close()
    }
    function escape(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.preventDefault()
        close()
        anchor.current?.focus({ preventScroll: true })
      }
    }
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('focusin', outside, true)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('focusin', outside, true)
      document.removeEventListener('keydown', escape)
    }
  }, [anchor, close])
  return createPortal(
    <div ref={panel} className={`c-pop ${calendar ? 'c-calendar' : 'c-menu'}`}>
      {children}
    </div>,
    document.body,
  )
}
