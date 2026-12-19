import { describe, expect, it } from 'vitest'
import { cn, frenchSpaces } from './index'

describe('cn', () => {
  it('knows the custom type scale and radii', () => {
    expect(cn('text-body text-label', 'text-[17px]')).toBe('text-label text-[17px]')
    expect(cn('rounded-pill', 'rounded-glass')).toBe('rounded-glass')
  })

  it('lets a className replace a component’s custom sizes', () => {
    expect(cn('min-h-control px-3.5', 'min-h-[48px] md:min-h-[34px]')).toBe('px-3.5 min-h-[48px] md:min-h-[34px]')
    expect(cn('min-w-hit', 'min-w-0')).toBe('min-w-0')
    expect(cn('h-control', 'h-10')).toBe('h-10')
  })
})

describe('frenchSpaces', () => {
  it('keeps « » and the ? ! : ; with their word', () => {
    expect(frenchSpaces('Supprimer le compte « alice » ?')).toBe('Supprimer le compte «\u00a0alice\u00a0»\u00a0?')
    expect(frenchSpaces('Attention : fichiers ; supprimés !')).toBe('Attention\u00a0: fichiers\u00a0; supprimés\u00a0!')
    expect(frenchSpaces('Rien à changer')).toBe('Rien à changer')
  })
})
