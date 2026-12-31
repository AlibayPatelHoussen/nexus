import { redraw } from '../ui/redraw'
import { kept } from './kept'
import type { Poll } from './model'

/** What Nexus answered; `data` is null when it could not, then `error` says why and `status` is 0 when nothing came */
export interface Answer<T> { data: T | null; status: number; error: string; code: string }

interface Said { status: number; body: Record<string, unknown> | null }

const GONE = 'Nexus ne répond pas. Vérifie la connexion de la télévision.'

/** The questions to Nexus (app-tv/API.md), which gave this page: always at its own address */
export class Api {
  private access = ''
  /** Changes on their way: what is read next waits for them */
  private changes = 0
  private waiting: (() => void)[] = []
  private renewing: Promise<Said | null> | null = null

  /** Nexus no longer knows this television */
  onSignedOut = () => {}

  get signedIn() { return !!kept.refresh }

  get<T>(path: string, seconds = 30) { return this.ask<T>('GET', path, undefined, seconds) }
  post<T>(path: string, body: unknown, seconds = 30) { return this.ask<T>('POST', path, body, seconds) }

  private async ask<T>(method: string, path: string, body: unknown, seconds: number): Promise<Answer<T>> {
    if (method === 'GET' && this.changes) await new Promise<void>((go) => { this.waiting.push(go) })
    const said = await this.exchange(method, path, body, seconds)
    redraw()
    return read<T>(said)
  }

  /** Something Nexus has to know, whose answer changes nothing here */
  tell(path: string, body?: unknown, method = 'POST') {
    this.changes++
    void this.exchange(method, path, body, 8).then(() => {
      if (--this.changes) return
      for (const go of this.waiting.splice(0)) go()
    })
  }

  private async exchange(method: string, path: string, body: unknown, seconds: number): Promise<Said> {
    let again = false
    for (;;) {
      if (!this.access && this.signedIn && path.indexOf('/api/auth/tv/') !== 0) {
        const trouble = await this.renew()
        if (trouble) return trouble
      }
      const said = await send(method, path, body, seconds, this.access)
      if (said.status !== 401 || said.body?.code || !this.signedIn || again) return said
      this.access = ''
      again = true
    }
  }

  // ── The session ─────────────────────────────────────

  /** Null: done. Else what Nexus said instead. */
  private renew(): Promise<Said | null> {
    if (!this.renewing) {
      this.renewing = send('POST', '/api/auth/refresh', { refreshToken: kept.refresh }, 20, '').then((said) => {
        this.renewing = null
        const token = (said.body?.data as { accessToken?: string } | undefined)?.accessToken
        if (said.status === 200 && token) {
          this.access = token
          return null
        }
        // (no network, a server starting again: the session is still good)
        if (said.status === 401) {
          this.forget()
          this.onSignedOut()
        }
        return said
      })
    }
    return this.renewing
  }

  private forget() {
    kept.refresh = ''
    this.access = ''
  }

  /** Has somebody said yes on a phone? Their session is then this television's. */
  async poll(deviceCode: string): Promise<Poll | null> {
    const { data } = await this.post<Poll>('/api/auth/tv/poll', { deviceCode })
    if (data?.status === 'ok' && data.refreshToken) {
      kept.refresh = data.refreshToken
      this.access = data.accessToken || ''
    }
    return data
  }

  /** Whatever Nexus says, this television forgets the session */
  async signOut() {
    await this.post('/api/auth/logout', { refreshToken: kept.refresh }, 8)
    this.forget()
  }
}

/** One question. (`fetch` came to the televisions of 2018.) */
function send(method: string, path: string, body: unknown, seconds: number, access: string): Promise<Said> {
  return new Promise((go) => {
    const asked = new XMLHttpRequest()
    const done = () => {
      let said: unknown = null
      // (else a page of what stands before Nexus)
      try { said = JSON.parse(asked.responseText) } catch { /* no answer of Nexus */ }
      go({ status: asked.status, body: said && typeof said === 'object' ? said as Record<string, unknown> : null })
    }
    asked.open(method, path)
    asked.timeout = seconds * 1000
    asked.onload = asked.onerror = asked.ontimeout = asked.onabort = done
    if (access) asked.setRequestHeader('Authorization', `Bearer ${access}`)
    if (body === undefined) return asked.send()
    asked.setRequestHeader('Content-Type', 'application/json')
    asked.send(JSON.stringify(body))
  })
}

function read<T>(said: Said): Answer<T> {
  const { status, body } = said
  // (« done », without anything to say: the answer itself)
  if (status >= 200 && status < 300 && body && body.success !== false) return { data: (body.data === undefined ? body : body.data) as T, status, error: '', code: '' }
  const error = typeof body?.error === 'string' ? body.error : status ? `Nexus a eu un problème (${status}). Réessaie dans un moment.` : GONE
  return { data: null, status, error, code: typeof body?.code === 'string' ? body.code : '' }
}
