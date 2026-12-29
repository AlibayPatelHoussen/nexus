import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import TvPage from './TvPage'
import { cleanCode, showCode } from './tvCode'
import { tvService, type AskingTv } from '@/services/tvService'
import { useAuthStore } from '@/stores/authStore'

/** The page the QR code of a television opens: which one it is, and nothing accepted without « Connecter ». */
const TV: AskingTv = { code: '47K29P', platform: 'roku', name: 'Salon · Roku Express 4K', location: 'Lyon, France', near: true }

function open(url: string) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={[url]}>
        <Routes><Route path="/tv" element={<TvPage />} /><Route path="/" element={<p>accueil</p>} /></Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}
const button = (name: string) => screen.getByRole('button', { name })

beforeEach(() => {
  useAuthStore.setState({ user: { username: 'alice', role: 'user', canMedia: true, canIptv: true } as never })
  vi.spyOn(tvService, 'asking').mockResolvedValue(TV)
  vi.spyOn(tvService, 'answer').mockResolvedValue({ name: 'Salon · Roku Express 4K' })
})
afterEach(() => { cleanup(); vi.restoreAllMocks() })

describe('/tv?code=', () => {
  it('shows the television and waits for « Connecter »', async () => {
    open('/tv?code=47k-29p')
    expect(await screen.findByText('Salon · Roku Express 4K')).toBeTruthy()
    expect(tvService.asking).toHaveBeenCalledWith('47K29P')
    expect(screen.getByText('47K-29P')).toBeTruthy()
    expect(screen.queryByText(/pas sur le même réseau/)).toBeNull()
    expect(tvService.answer).not.toHaveBeenCalled()
    fireEvent.click(button('Connecter'))
    expect(await screen.findByText('C’est fait')).toBeTruthy()
    expect(tvService.answer).toHaveBeenCalledWith('47K29P', true)
    fireEvent.click(button('Ouvrir Nexus ici'))
    expect(await screen.findByText('accueil')).toBeTruthy()
  })

  it('« Refuser » says no and leaves', async () => {
    open('/tv?code=47K29P')
    fireEvent.click(await screen.findByRole('button', { name: 'Refuser' }))
    expect(await screen.findByText('accueil')).toBeTruthy()
    expect(tvService.answer).toHaveBeenCalledWith('47K29P', false)
  })

  it('on another network: says so before anything', async () => {
    vi.mocked(tvService.asking).mockResolvedValue({ ...TV, near: false })
    open('/tv?code=47K29P')
    expect(await screen.findByText(/pas sur le même réseau que cet appareil \(Lyon, France\)/)).toBeTruthy()
  })

  it('an old code: it is typed again, asked once complete', async () => {
    vi.mocked(tvService.asking).mockRejectedValueOnce(Object.assign(new Error('404'), { isAxiosError: true, response: { status: 404, data: { error: 'Code inconnu ou expiré' } } }))
    open('/tv?code=AAAAAA')
    expect((await screen.findByRole('alert')).textContent).toBe('Code inconnu ou expiré')
    const field = screen.getByLabelText('Code affiché par la télévision') as HTMLInputElement
    await waitFor(() => expect(field.value).toBe(''))
    fireEvent.change(field, { target: { value: '47k 2' } })
    expect([field.value, vi.mocked(tvService.asking).mock.calls.length]).toEqual(['47K2', 1])
    fireEvent.change(field, { target: { value: '47k 29p' } })
    expect(await screen.findByText('Salon · Roku Express 4K')).toBeTruthy()
  })
})

it('codes: as typed, as shown', () => {
  expect([cleanCode(' 47k-29p… '), cleanCode('47K29P99'), showCode('47K29P')]).toEqual(['47K29P', '47K29P', '47K-29P'])
})
