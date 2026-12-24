import { describe, expect, it } from 'vitest'
import { isApple } from './clipboard'

const nav = (fields: Record<string, unknown>) => fields as unknown as Navigator

describe('isApple', () => {
  it('Mac, iPhone, iPad: ⌘V', () => {
    expect(isApple(nav({ platform: 'MacIntel' }))).toBe(true)
    expect(isApple(nav({ platform: 'iPhone' }))).toBe(true)
    expect(isApple(nav({ platform: 'Linux x86_64' }))).toBe(false)
    expect(isApple(nav({ platform: 'Win32' }))).toBe(false)
  })
})
