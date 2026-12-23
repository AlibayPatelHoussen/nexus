import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { AxiosError, type AxiosResponse } from 'axios'
import LoginPage from '@/pages/login/LoginPage'
import TwoFactorGroup from '@/pages/settings/TwoFactorGroup'
import { authService } from '@/services/authService'
import { twoFactorService } from '@/services/twoFactorService'
import { useAuthStore } from '@/stores/authStore'

vi.mock('@/services/versionService', () => ({ getServerHealth: () => Promise.resolve({ status: 'ok', iptvUrl: null }) }))
vi.mock('@/services/pushService', () => ({ resyncPush: () => Promise.resolve() }))

/** What the server refuses with */
const refused = (status: number, error: string, code?: string) =>
  new AxiosError(error, undefined, undefined, undefined, { status, data: { success: false, error, code } } as AxiosResponse)

function show(ui: React.ReactElement) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(<QueryClientProvider client={qc}><MemoryRouter>{ui}</MemoryRouter></QueryClientProvider>)
}

const signedIn = {
  accessToken: 'a', refreshToken: 'r',
  user: { id: '1', username: 'alice', email: 'a@b.fr', role: 'user', theme: 'dark' },
} as never

beforeEach(() => { vi.restoreAllMocks(); localStorage.clear(); useAuthStore.getState().logout() })

describe('Sign-in with the double authentication', () => {
  async function firstStep() {
    show(<LoginPage />)
    await userEvent.type(screen.getByLabelText('Identifiant'), 'alice')
    await userEvent.type(screen.getByLabelText('Mot de passe'), 'Secret123')
    await userEvent.click(screen.getByRole('button', { name: 'Se connecter' }))
  }

  it('asks for the code once the password is right, sends it by itself at the sixth digit', async () => {
    const login = vi.spyOn(authService, 'login').mockResolvedValueOnce({ codeRequired: true }).mockResolvedValueOnce(signedIn)
    await firstStep()
    const code = await screen.findByLabelText('Code à 6 chiffres') as HTMLInputElement
    expect(code.autocomplete).toBe('one-time-code')
    expect(code.inputMode).toBe('numeric')
    expect(document.activeElement).toBe(code)
    expect(useAuthStore.getState().accessToken).toBeNull()
    await userEvent.type(code, '123 45')
    expect(login).toHaveBeenCalledTimes(1)
    await userEvent.type(code, '6')
    await waitFor(() => expect(useAuthStore.getState().accessToken).toBe('a'))
    expect(login).toHaveBeenLastCalledWith('alice', 'Secret123', '123456')
    expect(localStorage.getItem('nexus_refresh_token')).toBe('r')
  })

  it('a wrong code says so and keeps the password; a recovery code in its place', async () => {
    const login = vi.spyOn(authService, 'login').mockResolvedValueOnce({ codeRequired: true })
      .mockRejectedValueOnce(refused(401, 'Code incorrect.', 'WRONG_CODE')).mockResolvedValueOnce(signedIn)
    await firstStep()
    await userEvent.type(await screen.findByLabelText('Code à 6 chiffres'), '000000')
    expect((await screen.findByRole('alert')).textContent).toBe('Code incorrect.')
    expect((screen.getByLabelText('Code à 6 chiffres') as HTMLInputElement).value).toBe('')

    await userEvent.click(screen.getByRole('button', { name: 'Utiliser un code de secours' }))
    expect(screen.queryByRole('alert')).toBeNull()
    await userEvent.type(screen.getByLabelText('Code de secours'), 'abcd-efgh-jkmn-pqrs')
    await userEvent.click(screen.getByRole('button', { name: 'Se connecter' }))
    await waitFor(() => expect(login).toHaveBeenLastCalledWith('alice', 'Secret123', 'abcd-efgh-jkmn-pqrs'))
  })

  it('no connection: the code typed stays; the password refused since: back to it', async () => {
    vi.spyOn(authService, 'login').mockResolvedValueOnce({ codeRequired: true })
      .mockRejectedValueOnce(new AxiosError('Network Error')).mockRejectedValueOnce(refused(401, 'Invalid credentials'))
    await firstStep()
    await userEvent.type(await screen.findByLabelText('Code à 6 chiffres'), '123456')
    expect((await screen.findByRole('alert')).textContent).toContain('Le serveur ne répond pas')
    expect((screen.getByLabelText('Code à 6 chiffres') as HTMLInputElement).value).toBe('123456')
    await userEvent.click(screen.getByRole('button', { name: 'Se connecter' }))
    expect(await screen.findByLabelText('Mot de passe')).toBeDefined()
    expect(screen.getByRole('alert').textContent).toBe('Identifiant ou mot de passe incorrect.')
  })
})

describe('Réglages › Double authentification', () => {
  const CODES = Array.from({ length: 8 }, (_, i) => `abcd-efgh-jkmn-pqr${i + 2}`)

  it('switched on: the password, then the key and a code of the app, then the recovery codes, shown once', async () => {
    const state = vi.spyOn(twoFactorService, 'state').mockResolvedValueOnce({ enabled: false, since: null, recoveryCodes: 0 })
      .mockResolvedValue({ enabled: true, since: '2026-12-23T10:00:00Z', recoveryCodes: 8 })
    vi.spyOn(twoFactorService, 'setUp').mockRejectedValueOnce(refused(401, 'Current password is incorrect', 'WRONG_PASSWORD'))
      .mockResolvedValueOnce({ key: 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ', uri: 'otpauth://totp/Nexus:alice?secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ' })
    const enable = vi.spyOn(twoFactorService, 'enable').mockRejectedValueOnce(refused(401, 'Code incorrect.', 'WRONG_CODE')).mockResolvedValueOnce(CODES)
    show(<TwoFactorGroup />)
    await userEvent.click(await screen.findByRole('button', { name: 'Activer…' }))

    await userEvent.type(screen.getByLabelText('Ton mot de passe'), 'Mauvais123{Enter}')
    expect((await screen.findByRole('alert')).textContent).toBe('Le mot de passe est incorrect.')
    await userEvent.clear(screen.getByLabelText('Ton mot de passe'))
    await userEvent.type(screen.getByLabelText('Ton mot de passe'), 'Secret123{Enter}')

    expect(await screen.findByText('GEZD GNBV GY3T QOJQ GEZD GNBV GY3T QOJQ')).toBeDefined()
    expect(await screen.findByRole('img', { name: /QR code/ })).toBeDefined()
    const activate = screen.getByRole('button', { name: 'Activer' }) as HTMLButtonElement
    expect(activate.disabled).toBe(true)
    await userEvent.type(screen.getByLabelText('Code affiché par l’app'), '111111{Enter}')
    expect((await screen.findByRole('alert')).textContent).toBe('Code incorrect.')
    await userEvent.type(screen.getByLabelText('Code affiché par l’app'), '222222{Enter}')

    const list = await screen.findByRole('list', { name: 'Codes de secours' })
    expect([...list.children].map((li) => li.textContent)).toEqual(CODES)
    expect(enable).toHaveBeenLastCalledWith('222222')
    // Shown once: neither Escape nor « Annuler » leaves them by mistake
    await userEvent.keyboard('{Escape}')
    expect(screen.getByRole('list', { name: 'Codes de secours' })).toBeDefined()
    expect(screen.queryByRole('button', { name: 'Annuler' })).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Terminé' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(screen.getByText('Activée')).toBeDefined()
    expect(screen.getByText('8 restants')).toBeDefined()
    expect(state).toHaveBeenCalledTimes(2)
  })

  it('switched off with the password and a code', async () => {
    vi.spyOn(twoFactorService, 'state').mockResolvedValueOnce({ enabled: true, since: '2026-12-23T10:00:00Z', recoveryCodes: 1 })
      .mockResolvedValue({ enabled: false, since: null, recoveryCodes: 0 })
    const disable = vi.spyOn(twoFactorService, 'disable').mockRejectedValueOnce(refused(401, 'Ce code a déjà servi : attends le suivant.', 'CODE_USED')).mockResolvedValueOnce()
    show(<TwoFactorGroup />)
    expect(await screen.findByText('1 restant')).toBeDefined()
    await userEvent.click(screen.getByRole('button', { name: 'Désactiver…' }))
    await userEvent.type(screen.getByLabelText('Ton mot de passe'), 'Secret123')
    await userEvent.type(screen.getByLabelText('Code de l’app, ou un code de secours'), '333333')
    await userEvent.click(screen.getByRole('button', { name: 'Désactiver' }))
    expect((await screen.findByRole('alert')).textContent).toBe('Ce code a déjà servi : attends le suivant.')
    await userEvent.type(screen.getByLabelText('Code de l’app, ou un code de secours'), '444444')
    await userEvent.click(screen.getByRole('button', { name: 'Désactiver' }))
    expect(await screen.findByText('Désactivée')).toBeDefined()
    expect(disable).toHaveBeenLastCalledWith('Secret123', '444444')
  })
})
