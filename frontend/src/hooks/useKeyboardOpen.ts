import { useEffect, useState } from 'react'

/** Fields that bring up the on-screen keyboard (not a checkbox, a slider, a date picker…) */
const TYPED = new Set(['text', 'search', 'email', 'url', 'tel', 'password', 'number'])

/** A field the keyboard writes into: a text input, a textarea, an editable block (not read-only / disabled). */
export function takesKeyboard(el: Element | null): boolean {
  if (el instanceof HTMLTextAreaElement) return !el.readOnly && !el.disabled
  if (el instanceof HTMLInputElement) return TYPED.has(el.type) && !el.readOnly && !el.disabled
  return el instanceof HTMLElement && el.isContentEditable === true
}

/**
 * The on-screen keyboard is up: a text field has the focus on a touch screen. iOS has no event for
 * the keyboard itself; its fields lose the focus when it goes (« OK », a tap elsewhere). Going from
 * one field to the next does not count as closing it (the next field gets the focus right after).
 */
export function useKeyboardOpen(): boolean {
  const [open, setOpen] = useState(false)
  useEffect(() => {
    const touch = window.matchMedia?.('(pointer: coarse)')
    const check = () => setOpen(!!touch?.matches && takesKeyboard(document.activeElement))
    let frame = 0
    const later = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(check) }
    check()
    document.addEventListener('focusin', check)
    document.addEventListener('focusout', later)
    return () => {
      cancelAnimationFrame(frame)
      document.removeEventListener('focusin', check)
      document.removeEventListener('focusout', later)
    }
  }, [])
  return open
}
