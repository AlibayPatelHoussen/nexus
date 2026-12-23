import { api } from './api'
import { useAuthStore } from '@/stores/authStore'
import type { User } from '@/types'

interface LoginResponse {
  accessToken:  string
  refreshToken: string
  user:         User
}

/** New tokens for this device, given when the others are signed out: it stays signed in. */
export function keepTokens(tokens: { accessToken?: string; refreshToken?: string } | undefined) {
  if (tokens?.refreshToken) localStorage.setItem('nexus_refresh_token', tokens.refreshToken)
  if (tokens?.accessToken) useAuthStore.getState().setAccessToken(tokens.accessToken)
}

export const authService = {
  /** `codeRequired`: the password is right, the double authentication asks for a code too */
  async login(username: string, password: string, code?: string): Promise<LoginResponse | { codeRequired: true }> {
    const { data } = await api.post<{ success: boolean; data: LoginResponse | { codeRequired: true } }>(
      '/auth/login',
      { username, password, ...(code ? { code } : {}) },
    )
    return data.data
  },

  async logout(refreshToken: string): Promise<void> {
    await api.post('/auth/logout', { refreshToken })
  },

  /** The account as the server knows it now (role, what it opens) */
  async me(): Promise<{ userId: string; username: string; role: User['role']; canMedia?: boolean; canIptv?: boolean }> {
    const { data } = await api.get<{ success: boolean; data: { userId: string; username: string; role: User['role']; canMedia?: boolean; canIptv?: boolean } }>('/auth/me')
    return data.data
  },

  async changeUsername(username: string, currentPassword: string): Promise<{ user: User; accessToken: string }> {
    const { data } = await api.patch<{ success: boolean; data: { user: User; accessToken: string } }>(
      '/auth/username', { username, currentPassword })
    return data.data
  },

  /** The other devices are signed out; this one gets new tokens (stored here) and stays signed in. */
  async changePassword(currentPassword: string, newPassword: string): Promise<void> {
    const { data } = await api.patch<{ data?: { accessToken?: string; refreshToken?: string } }>(
      '/auth/password', { currentPassword, newPassword })
    keepTokens(data.data)
  },
}
