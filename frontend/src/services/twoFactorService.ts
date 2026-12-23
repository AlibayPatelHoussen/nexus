import { api } from './api'
import { keepTokens } from './authService'

/** Réglages › Double authentification: a code from an authenticator app after the password. */

export interface TwoFactorState {
  enabled: boolean
  since: string | null
  /** Recovery codes not used yet */
  recoveryCodes: number
}

export const twoFactorService = {
  state: async () => (await api.get<{ data: TwoFactorState }>('/auth/two-factor')).data.data,

  /** The key for the app: as text, and as the address its QR code holds */
  setUp: async (password: string) =>
    (await api.post<{ data: { key: string; uri: string } }>('/auth/two-factor/setup', { password })).data.data,

  /** A code of the app switches it on: gives the recovery codes. The other devices are signed out. */
  enable: async (code: string): Promise<string[]> => {
    const { data } = await api.post<{ data: { recoveryCodes: string[]; accessToken?: string; refreshToken?: string } }>('/auth/two-factor/enable', { code })
    keepTokens(data.data)
    return data.data.recoveryCodes
  },

  disable: async (password: string, code: string) => { await api.post('/auth/two-factor/disable', { password, code }) },

  /** New recovery codes: the ones given before no longer work */
  renewCodes: async (password: string, code: string) =>
    (await api.post<{ data: { recoveryCodes: string[] } }>('/auth/two-factor/recovery-codes', { password, code })).data.data.recoveryCodes,
}
