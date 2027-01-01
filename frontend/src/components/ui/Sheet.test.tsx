import { useRef, useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import Sheet from './Sheet'
import { ConfirmProvider } from './ConfirmDialog'
import { useConfirm } from './useConfirm'

/** The keyboard in the windows: where the cursor goes when one opens, and which one has the keys. */
function Page({ fields }: { fields: boolean }) {
  const [open, setOpen] = useState(false)
  const first = useRef<HTMLInputElement>(null)
  const confirm = useConfirm()
  return (
    <>
      <button onClick={() => setOpen(true)}>Ouvrir</button>
      <div role="menu" tabIndex={-1} />
      <Sheet open={open} onClose={() => setOpen(false)} title="Feuille" initialFocus={fields ? first : undefined}>
        {fields && <><input ref={first} aria-label="Nom" /><input aria-label="E-mail" /></>}
        <button onClick={() => void confirm({ title: 'Sûr ?', danger: true })}>Supprimer</button>
        <button tabIndex={-1}>Flèches seulement</button>
      </Sheet>
    </>
  )
}
const wait = (ms = 300) => act(() => { vi.advanceTimersByTime(ms) })
const button = (name: string) => screen.getByRole('button', { name })
const field = (name: string) => screen.getByLabelText(name)
const at = (el: HTMLElement) => expect(document.activeElement).toBe(el)
const focus = (el: HTMLElement) => act(() => { el.focus() })
/** False when the window took the key for itself (the browser does nothing more with it) */
const press = (key: string, shiftKey = false) => fireEvent.keyDown(document.activeElement!, { key, shiftKey })
function open(fields = true) {
  render(<ConfirmProvider><Page fields={fields} /></ConfirmProvider>)
  focus(button('Ouvrir'))
  fireEvent.click(button('Ouvrir'))
}

beforeEach(() => {
  vi.useFakeTimers()
  // (jsdom lays nothing out: everything would be hidden)
  vi.spyOn(HTMLElement.prototype, 'offsetParent', 'get').mockImplementation(function (this: HTMLElement) { return this.parentElement })
})
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks() })

describe('a sheet and the keyboard', () => {
  it('gives the cursor to its first field, and back to the page when it closes', () => {
    open(); wait()
    at(field('Nom'))
    press('Escape'); wait()
    expect(screen.queryByRole('dialog')).toBeNull()
    at(button('Ouvrir'))
  })

  it('never takes the cursor from a field already chosen: what is being typed would go in the first one', () => {
    open(); focus(field('E-mail')); wait()
    at(field('E-mail'))
  })

  it('has the cursor itself when it begins with no field (no keyboard comes up on a phone)', () => {
    open(false); wait()
    at(screen.getByRole('dialog'))
    expect(press('Tab')).toBe(false)
    at(button('Supprimer'))
  })

  it('keeps Tab inside, both ways, and brings it back from the page behind', () => {
    open(); wait()
    expect(press('Tab')).toBe(true)          // from one field to the next: the browser does it
    press('Tab', true); at(button('Supprimer'))
    press('Tab'); at(field('Nom'))
    focus(button('Ouvrir')); press('Tab'); at(field('Nom'))
  })

  it('leaves the keys to an alert over it, and the page behind scrolls again once both are closed', () => {
    open(); wait()
    focus(button('Supprimer')); fireEvent.click(button('Supprimer')); wait()
    at(button('Annuler'))
    press('Tab', true); at(button('Confirmer'))
    press('Escape'); wait()
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(screen.queryByRole('dialog')).not.toBeNull()
    at(button('Supprimer'))
    expect(document.body.style.overflow).toBe('hidden')
    press('Escape'); wait()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.body.style.overflow).toBe('')
  })

  it('leaves the keys to a menu open over it', () => {
    open(); wait()
    focus(screen.getByRole('menu'))
    expect(press('Tab')).toBe(true)
    press('Escape'); wait()
    expect(screen.queryByRole('dialog')).not.toBeNull()
  })
})
