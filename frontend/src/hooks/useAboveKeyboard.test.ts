import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import { aboveKeyboard, useAboveKeyboard } from './useAboveKeyboard'

describe('la place au-dessus du clavier', () => {
  it('rien sans clavier, ni pour la barre du navigateur, ni pour une page agrandie', () => {
    expect(aboveKeyboard({ top: 0 }, { offsetTop: 0, height: 844, scale: 1 }, 844)).toBeNull()
    expect(aboveKeyboard({ top: 0 }, { offsetTop: 0, height: 800, scale: 1 }, 844)).toBeNull()
    expect(aboveKeyboard({ top: 0 }, { offsetTop: 100, height: 500, scale: 1.7 }, 844)).toBeNull()
  })
  it('jusqu’au clavier', () => {
    expect(aboveKeyboard({ top: 0 }, { offsetTop: 0, height: 508, scale: 1 }, 844)).toEqual({ top: 0, height: 508, screen: { top: 0, height: 508 } })
    expect(aboveKeyboard({ top: 60 }, { offsetTop: 0, height: 508, scale: 1 }, 844)).toMatchObject({ top: 0, height: 448 })
  })
  it('suit la page qu’iOS fait glisser', () => {
    expect(aboveKeyboard({ top: 0 }, { offsetTop: 336, height: 508, scale: 1 }, 844)).toEqual({ top: 336, height: 508, screen: { top: 336, height: 508 } })
    expect(aboveKeyboard({ top: 60 }, { offsetTop: 100, height: 508, scale: 1 }, 844)).toMatchObject({ top: 40, height: 508 })
  })
})

describe('useAboveKeyboard', () => {
  const vv = Object.assign(new EventTarget(), { height: 768, offsetTop: 0, scale: 1 })
  let block: HTMLDivElement, field: HTMLTextAreaElement
  beforeEach(() => {
    vi.stubGlobal('visualViewport', vv)
    vi.stubGlobal('innerHeight', 768)
    vv.height = 768
    block = document.body.appendChild(document.createElement('div'))
    field = block.appendChild(document.createElement('textarea'))
  })
  afterEach(() => { vi.unstubAllGlobals(); document.body.replaceChildren() })
  const keyboard = (height: number) => act(() => { vv.height = height; vv.dispatchEvent(new Event('resize')) })

  it('seulement quand le champ est dans le bloc, jusqu’à ce qu’il soit quitté', async () => {
    const { result } = renderHook(() => useAboveKeyboard({ current: block }))
    expect(result.current).toBeNull()
    act(() => field.focus())
    expect(result.current).toBeNull()                 // le clavier n'est pas encore là
    keyboard(432)
    expect(result.current).toMatchObject({ top: 0, height: 432 })
    act(() => field.blur())
    await vi.waitFor(() => expect(result.current).toBeNull())
    const other = document.body.appendChild(document.createElement('input'))
    act(() => other.focus())
    keyboard(400)
    expect(result.current).toBeNull()                 // un autre champ de la page
  })
})
