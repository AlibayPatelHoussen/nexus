import { api } from './api'

/** Réglages › Télévision: the televisions of this account, and those asking for it with a code (app-tv/). */

export interface Television {
  id: string
  platform: 'roku' | 'android'
  /** « Salon », else the television's model */
  name: string
  model: string | null
  appVersion: string | null
  location: string | null
  signedInAt: string
  lastActiveAt: string
}

/** The television behind a code, before « Connecter ». */
export interface AskingTv {
  /** « 47K29P » */
  code: string
  platform: 'roku' | 'android'
  name: string
  location: string | null
  /** On this device's network, or the server's */
  near: boolean
}

export const tvService = {
  list: async () => (await api.get<{ data: Television[] }>('/auth/tv')).data.data,
  disconnect: async (id: string) => { await api.delete(`/auth/tv/${id}`) },
  asking: async (code: string) => (await api.get<{ data: AskingTv }>(`/auth/tv/code/${encodeURIComponent(code)}`)).data.data,
  /** « Connecter » or « Refuser » */
  answer: async (code: string, accept: boolean) =>
    (await api.post<{ data: { name: string } }>(`/auth/tv/code/${encodeURIComponent(code)}`, { accept })).data.data,
}
