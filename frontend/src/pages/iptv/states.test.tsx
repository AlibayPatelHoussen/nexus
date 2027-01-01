import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { ChannelTile, statusText } from './ChannelTile'
import { labelName, timeLeft } from './labels'
import type { IptvChannel } from '@/services/iptvService'

afterEach(cleanup)

const channel = (extra: Partial<IptvChannel>): IptvChannel => ({
  id: 'A.fr', name: 'Chaîne A', altNames: [], country: 'FR', categories: ['news'], languages: [], logo: null, website: null, network: null,
  labels: [], status: 'unknown', statusReason: null, checkedAt: null, streams: [], favorite: false, ...extra,
} as IptvChannel)
const show = (c: IptvChannel) => render(
  <QueryClientProvider client={new QueryClient()}><ChannelTile channel={c} onOpen={vi.fn()} /></QueryClientProvider>)

describe('whether a channel works, in words', () => {
  it('says what the last test said, and why it failed', () => {
    expect(statusText({ status: 'online', statusReason: null })).toBe('Marche')
    expect(statusText({ status: 'offline', statusReason: 'accès refusé (HTTP 403)' })).toBe('En panne : accès refusé (HTTP 403)')
    expect(statusText({ status: 'offline', statusReason: null })).toBe('En panne')
    expect(statusText({ status: 'unknown', statusReason: null })).toBe('Pas encore testé')
    expect(statusText({ status: 'unknown', statusReason: 'yt-dlp absent' })).toBe('Impossible à tester : yt-dlp absent')
    expect(statusText({})).toBe('Pas encore testé')
  })

  it('on its tile: a green point, « En panne » and why, nothing for one never tested', () => {
    show(channel({ status: 'online' }))
    expect(screen.getByRole('img', { name: 'Marche' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Regarder Chaîne A' }).textContent).toContain('Actualités')
    cleanup()
    show(channel({ status: 'offline', statusReason: 'n’existe plus (HTTP 404)' }))
    const down = screen.getByRole('button', { name: 'Regarder Chaîne A (en panne)' })
    expect(down.textContent).toContain('En panne')
    expect(down.textContent).toContain('N’existe plus (HTTP 404)')
    expect(screen.queryByRole('img', { name: 'Marche' })).toBeNull()
    cleanup()
    show(channel({}))
    expect(screen.getByRole('button', { name: 'Regarder Chaîne A' }).textContent).not.toContain('panne')
    expect(screen.queryByRole('img', { name: 'Marche' })).toBeNull()
  })

  it('what the source says of a stream, in French', () => {
    expect(['Geo-blocked', 'Not 24/7', 'Else'].map(labelName)).toEqual(['réservé à son pays', 'pas 24 h/24', 'Else'])
  })
})

describe('timeLeft (a list being tested)', () => {
  const start = '2027-01-01T10:00:00.000Z'
  const after = (seconds: number) => Date.parse(start) + seconds * 1000
  it('follows the speed of what is done', () => {
    expect(timeLeft(start, 100, 364, after(60))).toBe('3 min')
    expect(timeLeft(start, 100, 200, after(5))).toBe('1 min')
    expect(timeLeft(start, 100, 13713, after(60))).toBe('2 h 17')
    expect(timeLeft(start, 100, 6100, after(60))).toBe('1 h')
    expect(timeLeft(start, 100, 6600, after(60))).toBe('1 h 05')
  })
  it('says nothing before it knows, nor at the end', () => {
    expect(timeLeft(start, 9, 364, after(60))).toBeNull()
    expect(timeLeft(start, 50, 364, after(3))).toBeNull()
    expect(timeLeft(start, 364, 364, after(300))).toBeNull()
  })
})
