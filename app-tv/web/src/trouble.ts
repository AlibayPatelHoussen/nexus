import type { Api } from './net/api'

/** An error nothing expected: Nexus keeps it in its log (`/api/client-errors`), a television has no other way to say it */
export function watchTrouble(api: Api) {
  const said: string[] = []
  const tell = (kind: string, error: unknown, where = '') => {
    const { name, message, stack } = (error ?? {}) as Partial<Error>
    const words = message ? `${name}: ${message}` : String(error)
    if (said.length >= 5 || said.indexOf(words) >= 0) return
    said.push(words)
    api.tell('/api/client-errors', { kind, message: words, stack: stack || where, url: location.pathname, commit: document.documentElement.getAttribute('data-build') })
  }
  window.addEventListener('error', (event) => { if (event.message) tell('error', event.error || event.message, `${event.filename}:${event.lineno}`) })
  window.addEventListener('unhandledrejection', (event) => tell('promise', event.reason))
}
