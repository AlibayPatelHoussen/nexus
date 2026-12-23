import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import SearchField from './SearchField'

const touchScreen = (coarse: boolean) => {
  window.matchMedia = vi.fn().mockReturnValue({ matches: coarse }) as unknown as typeof window.matchMedia
}

afterEach(() => { cleanup(); vi.useRealTimers() })

describe('SearchField', () => {
  it('the keyboard’s « Rechercher » key closes the keyboard on a touch screen (the tab bar comes back)', () => {
    vi.useFakeTimers()
    touchScreen(true)
    const keys = vi.fn()
    render(<SearchField value="one piece" onChange={() => {}} label="Rechercher" onKeyDown={keys} />)
    const field = screen.getByRole('searchbox')
    act(() => { field.focus() })
    fireEvent.keyDown(field, { key: 'a' })
    act(() => { vi.runAllTimers() })
    expect(document.activeElement).toBe(field)                 // typing goes on
    fireEvent.keyDown(field, { key: 'Enter' })
    act(() => { vi.runAllTimers() })
    expect(document.activeElement).not.toBe(field)
    expect(keys).toHaveBeenCalledTimes(2)                       // the page's own handler still runs
  })

  it('in a form: the field keeps the focus until the search is sent (iOS sends it after the key, not at once)', () => {
    vi.useFakeTimers()
    touchScreen(true)
    const sent = vi.fn((e: React.FormEvent) => { e.preventDefault() })
    render(<form onSubmit={sent} aria-label="f"><SearchField value="beware" onChange={() => {}} label="Rechercher" /></form>)
    const field = screen.getByRole('searchbox')
    act(() => { field.focus() })
    fireEvent.keyDown(field, { key: 'Enter' })
    act(() => { vi.runAllTimers() })
    expect(document.activeElement).toBe(field)
    fireEvent.submit(screen.getByRole('form'))
    act(() => { vi.runAllTimers() })
    expect(sent).toHaveBeenCalledTimes(1)
    expect(document.activeElement).not.toBe(field)
  })

  it('with a mouse and a keyboard: the field keeps the focus', () => {
    vi.useFakeTimers()
    touchScreen(false)
    render(<SearchField value="" onChange={() => {}} label="Rechercher" />)
    const field = screen.getByRole('searchbox')
    act(() => { field.focus() })
    fireEvent.keyDown(field, { key: 'Enter' })
    act(() => { vi.runAllTimers() })
    expect(document.activeElement).toBe(field)
  })
})
