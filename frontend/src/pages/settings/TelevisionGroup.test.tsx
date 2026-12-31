import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { Toaster } from 'react-hot-toast'
import TelevisionGroup from './TelevisionGroup'
import { ConfirmProvider } from '@/components/ui/ConfirmDialog'
import { tvService, type Roku } from '@/services/tvService'
import { useAuthStore } from '@/stores/authStore'

/** « Installer l'app sur une télévision… »: what is asked depends on the television chosen, then its code in the same sheet. */
const ROKU: Roku = { id: 'roku:X1', name: 'Télé du salon', model: 'Roku TV', state: 'ready', app: null }
const refused = (code: string, error: string) => Object.assign(new Error('422'), { isAxiosError: true, response: { status: 422, data: { success: false, code, error } } })

vi.mock('@/hooks/useStreamToken', () => ({ useStreamToken: () => 'tok' }))

async function open(role: 'admin' | 'user', rokus: Roku[]) {
  useAuthStore.setState({ user: { username: 'alice', role, canMedia: true, canIptv: true } as never })
  vi.spyOn(tvService, 'rokus').mockResolvedValue(rokus)
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ConfirmProvider><TelevisionGroup /></ConfirmProvider><Toaster />
    </QueryClientProvider>,
  )
  fireEvent.click(await screen.findByRole('button', { name: /Installer l’app sur une télévision/ }))
  return within(await screen.findByRole('dialog'))
}
const button = (name: string | RegExp) => screen.getByRole('button', { name }) as HTMLButtonElement

beforeEach(() => { vi.spyOn(tvService, 'list').mockResolvedValue([]); vi.spyOn(tvService, 'install').mockResolvedValue({ name: 'Télé du salon' }) })
afterEach(() => { cleanup(); vi.restoreAllMocks() })

describe('the app put on an Android TV', () => {
  it('an address to type on it, asked again while the app is not ready, then the code', async () => {
    const asked = vi.spyOn(tvService, 'androidAddress').mockRejectedValueOnce(refused('ANDROID_NOT_READY', 'Réessaie dans quelques minutes.')).mockResolvedValue('nexus.exemple.fr/tv/482915')
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      const sheet = await open('user', [])
      expect(asked).not.toHaveBeenCalled()
      fireEvent.click(sheet.getByRole('radio', { name: 'Android TV' }))
      expect((await sheet.findByRole('alert')).textContent).toBe('Réessaie dans quelques minutes.')
      await vi.advanceTimersByTimeAsync(31_000)
      expect(await sheet.findByText((_t, el) => el?.tagName === 'P' && el.textContent === 'nexus.exemple.fr/tv/482915')).toBeTruthy()
      expect(sheet.queryByRole('alert')).toBeNull()
      fireEvent.click(button('Suivant'))
      expect(await sheet.findByLabelText('Code affiché par la télévision')).toBeTruthy()
    } finally { vi.useRealTimers() }
  })
})

describe('an LG or a Samsung', () => {
  const typed = (sheet: Awaited<ReturnType<typeof open>>) => within(sheet.getByRole('list', { name: 'Installer l’app sur la télévision' }))

  it('the address to type on it, at home the closer one too, then the code', async () => {
    vi.spyOn(tvService, 'webAddresses').mockResolvedValue({ public: 'nexus.exemple.fr', home: '192.168.1.20:3001' })
    const sheet = await open('user', [])
    fireEvent.click(sheet.getByRole('radio', { name: 'LG/Samsung TV' }))
    expect(await typed(sheet).findByText('nexus.exemple.fr')).toBeTruthy()
    expect(typed(sheet).getByText('192.168.1.20:3001')).toBeTruthy()
    expect(typed(sheet).getByText(/^cadenas/)).toBeTruthy()
    fireEvent.click(button('Suivant'))
    expect(await sheet.findByLabelText('Code affiché par la télévision')).toBeTruthy()
  })

  it('a Nexus that is not on the internet: its address at home, no padlock', async () => {
    vi.spyOn(tvService, 'webAddresses').mockResolvedValue({ public: null, home: '192.168.1.20:3001' })
    const sheet = await open('user', [])
    fireEvent.click(sheet.getByRole('radio', { name: 'LG/Samsung TV' }))
    expect(await typed(sheet).findByText('192.168.1.20:3001')).toBeTruthy()
    expect(typed(sheet).queryByText(/cadenas/)).toBeNull()
  })
})

describe('the app put on a Roku', () => {
  it('a television to prepare: its steps, then the password by itself once ready, then the code', async () => {
    const sheet = await open('admin', [{ ...ROKU, state: 'off' }])
    expect(await sheet.findByText('Roku TV · À préparer')).toBeTruthy()
    expect(sheet.getByRole('img', { name: 'Accueil 3 fois, Haut 2 fois, Droite, Gauche, Droite, Gauche, Droite' })).toBeTruthy()
    expect(button('Installer').disabled).toBe(true)
    vi.mocked(tvService.rokus).mockResolvedValue([ROKU])
    const field = await sheet.findByLabelText('Mot de passe choisi sur la télévision', undefined, { timeout: 5000 })
    expect(sheet.queryByText(/Enable installer/)).toBeNull()

    vi.mocked(tvService.install).mockRejectedValueOnce(refused('ROKU_PASSWORD', 'Mot de passe refusé'))
    fireEvent.change(field, { target: { value: 'autre' } })
    fireEvent.click(button('Installer'))
    expect((await sheet.findByRole('alert')).textContent).toBe('Mot de passe refusé')
    fireEvent.change(field, { target: { value: 'salon1' } })
    fireEvent.click(button('Installer'))
    expect(await sheet.findByText('L’app est sur « Télé du salon » : saisis le code qu’elle affiche en s’ouvrant.')).toBeTruthy()
    expect(tvService.install).toHaveBeenLastCalledWith({ id: 'roku:X1', password: 'salon1' })
    expect(sheet.getByLabelText('Code affiché par la télévision')).toBeTruthy()
  }, 10_000)

  it('a newer version: one button, no password nor code', async () => {
    const sheet = await open('admin', [{ ...ROKU, app: 'old' }])
    await waitFor(() => expect(button('Mettre à jour').disabled).toBe(false))
    expect(sheet.queryByLabelText(/Mot de passe/)).toBeNull()
    fireEvent.click(button('Mettre à jour'))
    expect(await screen.findByText('Nexus est à jour sur « Télé du salon »')).toBeTruthy()
    expect(tvService.install).toHaveBeenCalledWith({ id: 'roku:X1' })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('none found: by its address', async () => {
    const sheet = await open('admin', [])
    fireEvent.change(await sheet.findByLabelText('Adresse de la Roku'), { target: { value: ' 192.168.1.9 ' } })
    expect(button('Installer').disabled).toBe(true)
    fireEvent.change(sheet.getByLabelText('Mot de passe choisi sur la télévision'), { target: { value: 'x' } })
    vi.mocked(tvService.install).mockRejectedValueOnce(refused('ROKU_UNKNOWN', 'Pas de Roku à cette adresse.'))
    fireEvent.click(button('Installer'))
    expect((await sheet.findByRole('alert')).textContent).toBe('Pas de Roku à cette adresse.')
    expect(tvService.install).toHaveBeenCalledWith({ host: '192.168.1.9', password: 'x' })
  })

  it('a « user » account: the file and how, then the code', async () => {
    const sheet = await open('user', [ROKU])
    expect(sheet.getByRole('button', { name: 'nexus-roku.zip' })).toBeTruthy()
    expect(tvService.rokus).not.toHaveBeenCalled()
    fireEvent.click(button('Suivant'))
    expect(await sheet.findByLabelText('Code affiché par la télévision')).toBeTruthy()
  })
})
