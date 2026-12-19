import { useAuthStore } from '@/stores/authStore'
import { FRONTEND_COMMIT } from '@/services/versionService'

/**
 * Errors of the interface sent to the server's log (backend `routes/clientErrors.ts`): a page that
 * crashed (ErrorBoundary), an error or a promise nothing caught. Each message once per page load, ten
 * at most; the expected ones (a request that failed — the page says so —, a video's play() refused…)
 * are not sent.
 */

const MAX_PER_LOAD = 10
const seen = new Set<string>()

/** The code of a page could not be loaded: Nexus was updated since this page opened (its files changed). */
export function isChunkError(err: unknown): boolean {
  const text = err instanceof Error ? `${err.name} ${err.message}` : String(err)
  return /Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module|ChunkLoadError|Unable to preload CSS/i.test(text)
}

/** Errors that are part of normal life, never sent. */
export function isExpected(err: unknown): boolean {
  if (!(err instanceof Error)) return true
  if ((err as { isAxiosError?: boolean }).isAxiosError) return true          // the request's own error, shown by the page
  if (['AbortError', 'CanceledError', 'NotAllowedError'].includes(err.name)) return true   // cancelled, autoplay refused
  return /ResizeObserver loop|play\(\) request was interrupted|Load failed|NetworkError|Failed to fetch$/i.test(err.message)
}

export function reportError(err: unknown, extra: { kind?: string; componentStack?: string } = {}) {
  const e = err instanceof Error ? err : new Error(String(err))
  const message = `${e.name}: ${e.message}`
  if (seen.has(message) || seen.size >= MAX_PER_LOAD) return
  seen.add(message)
  const token = useAuthStore.getState().accessToken
  try {
    void fetch('/api/client-errors', {
      method: 'POST',
      keepalive: true,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify({
        kind: extra.kind ?? 'error',
        message,
        stack: e.stack?.slice(0, 6000),
        componentStack: extra.componentStack?.slice(0, 3000),
        url: window.location.pathname,
        commit: FRONTEND_COMMIT,
      }),
    }).catch(() => {})
  } catch { /* never an error about an error */ }
}

let installed = false

/** Errors and promises nothing caught, anywhere in the app. */
export function installErrorReporting() {
  if (installed) return
  installed = true
  window.addEventListener('error', (ev) => {
    // Without `error`: an image or a script of another site that failed, nothing to say
    if (ev.error && !isExpected(ev.error) && !isChunkError(ev.error)) reportError(ev.error, { kind: 'error' })
  })
  window.addEventListener('unhandledrejection', (ev) => {
    if (!isExpected(ev.reason) && !isChunkError(ev.reason)) reportError(ev.reason, { kind: 'promise' })
  })
}

export const _test = { reset: () => seen.clear() }
