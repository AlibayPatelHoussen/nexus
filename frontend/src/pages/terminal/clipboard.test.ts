import { describe, expect, it } from 'vitest'
import { clipboardReadRemembered, isApple } from './clipboard'

const nav = (fields: Record<string, unknown>) => fields as unknown as Navigator
const clipboard = { readText: async () => '' }

describe('clipboardReadRemembered', () => {
  it('Chromium: the permission is kept, so « Coller » reads the clipboard itself', async () => {
    const query = async () => ({ state: 'prompt' })
    expect(await clipboardReadRemembered(nav({ clipboard, permissions: { query } }))).toBe(true)
    expect(await clipboardReadRemembered(nav({ clipboard, permissions: { query: async () => ({ state: 'granted' }) } }))).toBe(true)
  })

  it('refused once: never asked again, the paste field instead', async () => {
    expect(await clipboardReadRemembered(nav({ clipboard, permissions: { query: async () => ({ state: 'denied' }) } }))).toBe(false)
  })

  it('Safari / Firefox (no clipboard-read permission: they ask at every read) → the paste field', async () => {
    const query = async () => { throw new TypeError('clipboard-read is not a valid PermissionName') }
    expect(await clipboardReadRemembered(nav({ clipboard, permissions: { query } }))).toBe(false)
    expect(await clipboardReadRemembered(nav({ clipboard }))).toBe(false)
    expect(await clipboardReadRemembered(nav({}))).toBe(false)
  })
})

describe('isApple', () => {
  it('Mac, iPhone, iPad: ⌘V', () => {
    expect(isApple(nav({ platform: 'MacIntel' }))).toBe(true)
    expect(isApple(nav({ platform: 'iPhone' }))).toBe(true)
    expect(isApple(nav({ platform: 'Linux x86_64' }))).toBe(false)
    expect(isApple(nav({ platform: 'Win32' }))).toBe(false)
  })
})
