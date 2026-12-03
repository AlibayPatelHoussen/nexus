import { describe, expect, it } from 'vitest'
import { sessionRefused } from './api'

const answer = (status: number) => Object.assign(new Error(`HTTP ${status}`), { response: { status } })

describe('sessionRefused', () => {
  it('Nexus refusing the session (401), or no session on this device: signed out', () => {
    expect(sessionRefused(answer(401))).toBe(true)
    expect(sessionRefused(new Error('No refresh token'))).toBe(true)
  })

  it('the server off or restarting (Cloudflare 502 / 52x, 503, 504), too many tries, no connection: still signed in', () => {
    for (const status of [500, 502, 503, 504, 520, 521, 522, 523, 524, 530, 429]) expect(sessionRefused(answer(status))).toBe(false)
    expect(sessionRefused(new Error('Network Error'))).toBe(false)
    expect(sessionRefused(undefined)).toBe(false)
  })
})
