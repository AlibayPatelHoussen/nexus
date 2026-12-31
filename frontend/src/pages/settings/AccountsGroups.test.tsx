import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { UsersGroup } from './AccountsGroups'
import { ConfirmProvider } from '@/components/ui/ConfirmDialog'
import { usersService, type Account } from '@/services/usersService'

/** « Ajouter un utilisateur… »: the e-mail is optional, the eye shows the password being chosen; « Nouveau mot de passe… » when it is forgotten. */
const LEA: Account = {
  id: 'lea', username: 'lea', email: null, role: 'user', createdAt: '2026-12-31T12:00:00Z', lastLogin: null,
  expiresAt: null, expired: false, devices: 0, access: 'all', twoFactor: false,
}

async function open(row: string) {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ConfirmProvider><UsersGroup /></ConfirmProvider>
    </QueryClientProvider>,
  )
  fireEvent.click(await screen.findByRole('button', { name: new RegExp(row) }))
  return within(await screen.findByRole('dialog'))
}
const type = (sheet: Awaited<ReturnType<typeof open>>, label: string, value: string) =>
  fireEvent.change(sheet.getByLabelText(label), { target: { value } })
const create = (sheet: Awaited<ReturnType<typeof open>>) => sheet.getByRole('button', { name: 'Créer' }) as HTMLButtonElement

beforeEach(() => {
  vi.spyOn(usersService, 'list').mockResolvedValue([LEA])
  vi.spyOn(usersService, 'sessions').mockResolvedValue([])
  vi.spyOn(usersService, 'logins').mockResolvedValue([])
})
afterEach(() => { cleanup(); vi.restoreAllMocks() })

describe('a new account', () => {
  it('is made without an e-mail', async () => {
    const made = vi.spyOn(usersService, 'create').mockResolvedValue({ id: 'x' })
    const sheet = await open('Ajouter un utilisateur')
    type(sheet, 'Nom d’utilisateur', 'paul')
    expect(create(sheet).disabled).toBe(true)
    type(sheet, 'Mot de passe', 'Azerty123')
    fireEvent.click(create(sheet))
    await waitFor(() => expect(made).toHaveBeenCalledTimes(1))
    expect(made.mock.calls[0][0]).toMatchObject({ username: 'paul', email: null, password: 'Azerty123' })
  })

  it('an address left unfinished is told once the field is left, and holds the account back', async () => {
    const sheet = await open('Ajouter un utilisateur')
    type(sheet, 'Nom d’utilisateur', 'paul')
    type(sheet, 'Mot de passe', 'Azerty123')
    const field = sheet.getByLabelText('E-mail (facultatif)')
    type(sheet, 'E-mail (facultatif)', 'paul@')
    expect(sheet.queryByRole('alert')).toBeNull()
    fireEvent.blur(field)
    expect(sheet.getByRole('alert').textContent).toMatch(/^Adresse incomplète/)
    expect(create(sheet).disabled).toBe(true)
    type(sheet, 'E-mail (facultatif)', 'paul@exemple.fr')
    expect(sheet.queryByRole('alert')).toBeNull()
    expect(create(sheet).disabled).toBe(false)
  })

  it('a name already taken: the e-mail is not blamed when there is none', async () => {
    vi.spyOn(usersService, 'create').mockRejectedValue(Object.assign(new Error('409'), { isAxiosError: true, response: { status: 409, data: {} } }))
    const sheet = await open('Ajouter un utilisateur')
    type(sheet, 'Nom d’utilisateur', 'lea')
    type(sheet, 'Mot de passe', 'Azerty123')
    fireEvent.click(create(sheet))
    expect((await sheet.findByRole('alert')).textContent).toBe('Ce nom est déjà utilisé.')
  })

  it('the eye shows the password, typed as it is, then hides it again', async () => {
    const sheet = await open('Ajouter un utilisateur')
    const field = sheet.getByLabelText('Mot de passe') as HTMLInputElement
    type(sheet, 'Mot de passe', 'Azerty123')
    expect(field.type).toBe('password')
    fireEvent.click(sheet.getByRole('button', { name: 'Afficher le mot de passe' }))
    expect([field.type, field.value]).toEqual(['text', 'Azerty123'])
    // An iPhone would put a capital first and correct the word
    expect([field.getAttribute('autocapitalize'), field.getAttribute('autocorrect'), field.getAttribute('spellcheck')]).toEqual(['none', 'off', 'false'])
    fireEvent.click(sheet.getByRole('button', { name: 'Masquer le mot de passe' }))
    expect(field.type).toBe('password')
  })
})

describe('a password forgotten', () => {
  const save = (sheet: Awaited<ReturnType<typeof open>>) => sheet.getByRole('button', { name: 'Enregistrer' }) as HTMLButtonElement
  const start = async () => {
    const sheet = await open('lea')
    fireEvent.click(sheet.getByRole('button', { name: 'Nouveau mot de passe…' }))
    return sheet
  }

  it('another one, that can be read before it is given to the person', async () => {
    const set = vi.spyOn(usersService, 'setPassword').mockResolvedValue()
    const sheet = await start()
    const field = sheet.getByLabelText('Nouveau mot de passe') as HTMLInputElement
    expect(document.activeElement).toBe(field)
    type(sheet, 'Nouveau mot de passe', 'court')
    expect(sheet.getByRole('alert').textContent).toMatch(/^8 à 72 caractères/)
    expect(save(sheet).disabled).toBe(true)
    type(sheet, 'Nouveau mot de passe', 'Nouveau123')
    fireEvent.click(sheet.getByRole('button', { name: 'Afficher le mot de passe' }))
    expect([field.type, field.value]).toEqual(['text', 'Nouveau123'])
    fireEvent.click(save(sheet))
    // Done: the field goes, the button is back
    expect(await sheet.findByRole('button', { name: 'Nouveau mot de passe…' })).toBeTruthy()
    expect(set.mock.calls).toEqual([['lea', 'Nouveau123']])
    expect(sheet.queryByLabelText('Nouveau mot de passe')).toBeNull()
  })

  it('refused: what was typed stays there', async () => {
    vi.spyOn(usersService, 'setPassword').mockRejectedValue(new Error('no answer'))
    const sheet = await start()
    type(sheet, 'Nouveau mot de passe', 'Nouveau123')
    fireEvent.click(save(sheet))
    await waitFor(() => expect(save(sheet).disabled).toBe(false))
    expect((sheet.getByLabelText('Nouveau mot de passe') as HTMLInputElement).value).toBe('Nouveau123')
  })

  it('« Annuler » forgets it', async () => {
    const sheet = await start()
    type(sheet, 'Nouveau mot de passe', 'Nouveau123')
    fireEvent.click(sheet.getByRole('button', { name: 'Annuler' }))
    fireEvent.click(sheet.getByRole('button', { name: 'Nouveau mot de passe…' }))
    expect((sheet.getByLabelText('Nouveau mot de passe') as HTMLInputElement).value).toBe('')
  })

  it('not for an administrator: the terminal', async () => {
    vi.spyOn(usersService, 'list').mockResolvedValue([{ ...LEA, role: 'admin' }])
    const sheet = await open('lea')
    expect(sheet.getByText('Administrateur')).toBeTruthy()
    expect(sheet.queryByRole('button', { name: 'Nouveau mot de passe…' })).toBeNull()
  })
})

it('the sheet of an account without an e-mail says nothing of it', async () => {
  const sheet = await open('lea')
  expect(sheet.getByText('Type de compte')).toBeTruthy()
  expect(sheet.queryByText('E-mail')).toBeNull()
})
