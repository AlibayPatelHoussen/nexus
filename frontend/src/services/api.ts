import axios from 'axios'
import { useAuthStore } from '@/stores/authStore'

export const api = axios.create({
  baseURL: '/api',
  headers: { 'Content-Type': 'application/json' },
})

// ── Token helpers ────────────────────────────────────
let refreshing: Promise<string> | null = null

/** Why this device was signed out, shown once on the sign-in screen. */
export type SignOutReason = 'expired' | 'ended'
const REASON_KEY = 'nexus_signed_out'
export function takeSignOutReason(): SignOutReason | null {
  try {
    const r = sessionStorage.getItem(REASON_KEY)
    sessionStorage.removeItem(REASON_KEY)
    return r === 'expired' || r === 'ended' ? r : null
  } catch { return null }
}
/**
 * The session is over only when Nexus itself refuses it (401: signed out from Réglages, new password
 * elsewhere, account expired) — or this device has none. Without a connection, while the server
 * restarts (502 / 503 / 504, or Cloudflare's 52x when it is off) or after too many tries (429),
 * this device stays signed in and asks again later.
 */
export function sessionRefused(err: unknown): boolean {
  if ((err as Error | undefined)?.message === 'No refresh token') return true
  return (err as { response?: { status?: number } } | undefined)?.response?.status === 401
}

function rememberSignOut(err: unknown) {
  const res = (err as { response?: { status?: number; data?: { code?: string } } }).response
  if (res?.status !== 401) return            // network error, server restarting: not a sign-out
  try { sessionStorage.setItem(REASON_KEY, res.data?.code === 'ACCOUNT_EXPIRED' ? 'expired' : 'ended') } catch { /* private mode */ }
}

/** Get a new access token from the refresh token (concurrent calls share one request). */
export function refreshAccessToken(): Promise<string> {
  if (!refreshing) {
    refreshing = (async () => {
      const refreshToken = localStorage.getItem('nexus_refresh_token')
      if (!refreshToken) throw new Error('No refresh token')
      try {
        const { data } = await axios.post('/api/auth/refresh', { refreshToken })
        const token = data.data.accessToken as string
        useAuthStore.getState().setAccessToken(token)
        return token
      } catch (err) {
        // The session ended (signed out from Réglages, new password elsewhere, account expired)
        rememberSignOut(err)
        throw err
      }
    })().finally(() => { refreshing = null })
  }
  return refreshing
}

/** Seconds before expiry at which a token is considered stale. */
const EXPIRY_MARGIN_S = 30

export function tokenExpiresAt(token: string): number | null {
  try {
    const payload = JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')))
    return typeof payload.exp === 'number' ? payload.exp : null
  } catch {
    return null
  }
}

/** Current access token, refreshed first if missing or about to expire. */
export async function getFreshAccessToken(): Promise<string> {
  const token = useAuthStore.getState().accessToken
  const exp   = token ? tokenExpiresAt(token) : null
  if (token && exp && exp - EXPIRY_MARGIN_S > Date.now() / 1000) return token
  return refreshAccessToken()
}

// ── Request interceptor: attach token ────────────────
api.interceptors.request.use((config) => {
  const token = useAuthStore.getState().accessToken
  if (token) config.headers.Authorization = `Bearer ${token}`
  return config
})

/** Refused for what was typed (current password, code of the double authentication): the session itself is fine */
const TYPED_WRONG = ['WRONG_PASSWORD', 'WRONG_CODE', 'CODE_USED']

// ── Response interceptor: handle 401 / refresh ───────
api.interceptors.response.use(
  (res) => res,
  async (error) => {
    const original = error.config

    if (error.response?.status === 401 && !TYPED_WRONG.includes(error.response.data?.code) && original && !original._retry) {
      original._retry = true

      try {
        const token = await refreshAccessToken()
        original.headers.Authorization = `Bearer ${token}`
        return api(original)
      } catch (refreshError) {
        // Only Nexus refusing the session ends it: without a connection (metro, plane, offline
        // mangas) or while the server restarts, this device stays signed in
        if (sessionRefused(refreshError)) useAuthStore.getState().logout()
        return Promise.reject(error)
      }
    }

    return Promise.reject(error)
  },
)
