import { useEffect, useRef, useState } from 'react'

/** Keeps a sheet mounted during its closing animation. */
export function usePresence(open: boolean, exitMs = 200) {
  const [mounted, setMounted] = useState(open)
  const [closing, setClosing] = useState(false)
  useEffect(() => {
    if (open) { setMounted(true); setClosing(false); return }
    if (!mounted) return
    setClosing(true)
    const t = setTimeout(() => { setMounted(false); setClosing(false) }, exitMs)
    return () => clearTimeout(t)
  }, [open, mounted, exitMs])
  return { mounted, closing }
}

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]'

/** The windows open now, the one on top last: the keys are for that one, and the page behind scrolls again after the last */
const windows: React.RefObject<HTMLElement | null>[] = []
let pageOverflow = ''

/**
 * Modal behaviour: Escape closes, Tab stays inside, page behind does not
 * scroll, focus goes back where it was on close.
 */
export function useModal(open: boolean, onClose: () => void, initialFocus?: React.RefObject<HTMLElement | null>) {
  // Read when it is needed, never kept: the window is drawn just after it opens (usePresence)
  const ref = useRef<HTMLDivElement>(null)
  const close = useRef(onClose)
  close.current = onClose

  useEffect(() => {
    if (!open) return
    const before = document.activeElement as HTMLElement | null
    if (!windows.length) { pageOverflow = document.body.style.overflow; document.body.style.overflow = 'hidden' }
    windows.push(ref)
    const t = setTimeout(() => {
      const box = ref.current
      // Already in one of its fields: the cursor is never taken from there
      if (!box || box.contains(document.activeElement)) return
      const field = initialFocus?.current ?? box.querySelector<HTMLElement>('[data-autofocus]')
      if (field) field.focus()
      else box.focus({ preventScroll: true })
    }, 30)

    const onKey = (e: KeyboardEvent) => {
      const box = ref.current
      // (a menu open over the window closes by itself)
      if (!box || windows.at(-1) !== ref || (e.target as Element | null)?.closest?.('[role="menu"]')) return
      if (e.key === 'Escape') { e.stopPropagation(); close.current(); return }
      if (e.key !== 'Tab') return
      const items = Array.from(box.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((el) => el.tabIndex >= 0 && el.offsetParent !== null)
      if (!items.length) return
      const at = document.activeElement, first = items[0], last = items[items.length - 1]
      const out = at === box || !box.contains(at) || at === (e.shiftKey ? first : last)
      if (out) { (e.shiftKey ? last : first).focus(); e.preventDefault() }
    }
    document.addEventListener('keydown', onKey, true)
    return () => {
      clearTimeout(t)
      document.removeEventListener('keydown', onKey, true)
      windows.splice(windows.indexOf(ref), 1)
      if (!windows.length) document.body.style.overflow = pageOverflow
      before?.focus?.()
    }
  }, [open, initialFocus])

  return ref
}
