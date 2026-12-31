import { api } from './api'
import { withStreamToken } from './streamToken'

/** Réglages › Télévision: the televisions of this account, and those asking for it with a code (app-tv/). */

/** `web`: an LG or a Samsung, which opens Nexus' own page for them */
export type TvPlatform = 'roku' | 'android' | 'web'

export interface Television {
  id: string
  platform: TvPlatform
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
  platform: TvPlatform
  name: string
  location: string | null
  /** On this device's network, or the server's */
  near: boolean
}

/** A Roku of the server's network. `app`: what Nexus put on it (it kept its password), `old` when it has a newer one. */
export interface Roku {
  id: string
  name: string
  model: string | null
  /** `off`: its developer mode is not on yet; `away`: no answer right now (it starts again after that) */
  state: 'ready' | 'off' | 'away'
  app: 'current' | 'old' | null
}

export const tvService = {
  list: async () => (await api.get<{ data: Television[] }>('/auth/tv')).data.data,
  disconnect: async (id: string) => { await api.delete(`/auth/tv/${id}`) },
  asking: async (code: string) => (await api.get<{ data: AskingTv }>(`/auth/tv/code/${encodeURIComponent(code)}`)).data.data,
  /** « Connecter » or « Refuser » */
  answer: async (code: string, accept: boolean) =>
    (await api.post<{ data: { name: string } }>(`/auth/tv/code/${encodeURIComponent(code)}`, { accept })).data.data,

  // The app itself (admins): the Rokus found, Nexus on one of them (or on the one at an address)
  rokus: async () => (await api.get<{ data: Roku[] }>('/tv/app/rokus')).data.data,
  install: async (on: { id?: string; host?: string; password?: string }) =>
    (await api.post<{ data: { name: string } }>('/tv/app/install', on, { timeout: 200_000 })).data.data,
  /** The app's file, to put on a Roku by hand */
  fileUrl: (token: string) => withStreamToken('/api/tv/app/roku', token),
  /** Android TV: where the app is for an hour, typed on the television (« nexus.exemple.fr/tv/482915 ») */
  androidAddress: async () => (await api.post<{ data: { address: string } }>('/tv/app/link')).data.data.address,
  /** LG and Samsung: Nexus' address typed once on the television: on the internet, and on the server's own network */
  webAddresses: async () => (await api.get<{ data: { public: string | null; home: string | null } }>('/tv/app/web')).data.data,
}
