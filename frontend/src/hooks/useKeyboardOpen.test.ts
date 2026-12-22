import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import { takesKeyboard, useKeyboardOpen } from './useKeyboardOpen'

const touchScreen = (coarse: boolean) => {
  window.matchMedia = vi.fn().mockReturnValue({ matches: coarse }) as unknown as typeof window.matchMedia
}
const field = (html: string) => {
  const box = document.createElement('div')
  box.innerHTML = html
  document.body.appendChild(box)
  return box.firstElementChild as HTMLElement
}
const nextFrame = () => new Promise((r) => requestAnimationFrame(() => r(null)))

afterEach(() => { document.body.innerHTML = '' })

describe('useKeyboardOpen', () => {
  it('the fields the keyboard writes into', () => {
    expect(takesKeyboard(field('<textarea></textarea>'))).toBe(true)
    expect(takesKeyboard(field('<input type="search">'))).toBe(true)
    expect(takesKeyboard(field('<input>'))).toBe(true)
    expect(takesKeyboard(field('<input type="checkbox">'))).toBe(false)
    expect(takesKeyboard(field('<input type="range">'))).toBe(false)
    expect(takesKeyboard(field('<input readonly>'))).toBe(false)
    expect(takesKeyboard(field('<button>OK</button>'))).toBe(false)
    expect(takesKeyboard(null)).toBe(false)
  })

  it('up while a text field has the focus on a touch screen, down once it is left', async () => {
    touchScreen(true)
    const { result } = renderHook(() => useKeyboardOpen())
    const message = field('<textarea aria-label="Message pour Jarvis"></textarea>')
    const search = field('<input type="search">')
    expect(result.current).toBe(false)
    act(() => { message.focus() })
    expect(result.current).toBe(true)
    // From one field to the next: it stays up
    act(() => { search.focus() })
    await act(nextFrame)
    expect(result.current).toBe(true)
    act(() => { search.blur() })
    await act(nextFrame)
    expect(result.current).toBe(false)
  })

  it('a mouse and a keyboard (a narrow window on a computer): nothing to make room for', () => {
    touchScreen(false)
    const { result } = renderHook(() => useKeyboardOpen())
    act(() => { field('<input type="search">').focus() })
    expect(result.current).toBe(false)
  })
})
