import { Component, type ErrorInfo, type ReactNode } from 'react'
import { RefreshCw, TriangleAlert } from 'lucide-react'
import Button from '@/components/ui/Button'
import EmptyState from '@/components/ui/EmptyState'
import { cn } from '@/utils'
import { isChunkError, reportError } from '@/services/clientErrors'

const RELOADED_KEY = 'nexus-reloaded-for-update'

/**
 * Nexus was updated while this page was open: the code of the page asked for is gone from the server.
 * Reloads once (the new version), never twice in a minute (a server really missing a file would loop).
 */
export function reloadForUpdate(): boolean {
  try {
    const last = Number(sessionStorage.getItem(RELOADED_KEY))
    if (last && Date.now() - last < 60_000) return false
    sessionStorage.setItem(RELOADED_KEY, String(Date.now()))
  } catch { return false }
  window.location.reload()
  return true
}

interface Props {
  children: ReactNode
  /** When it changes (the page's address), the error is forgotten: another page opens normally. */
  resetKey?: string
  /** The whole screen (the app's root) rather than the page's place in the app. */
  full?: boolean
}

interface State {
  error: Error | null
  key?: string
}

/**
 * A page that crashes shows what happened and what to do, never a white screen: « Réessayer »,
 * « Recharger »; the error goes to the server's log. Around each page (the sidebar / tab bar stay)
 * and around the whole app.
 */
export default class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null, key: this.props.resetKey }

  static getDerivedStateFromError(error: Error): Partial<State> {
    return { error }
  }

  static getDerivedStateFromProps(props: Props, state: State): Partial<State> | null {
    return props.resetKey !== state.key ? { error: null, key: props.resetKey } : null
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    if (isChunkError(error) && reloadForUpdate()) return
    reportError(error, { kind: 'render', componentStack: info.componentStack ?? undefined })
  }

  render() {
    const { error } = this.state
    if (!error) return this.props.children
    return <ErrorScreen error={error} full={this.props.full} onRetry={() => this.setState({ error: null })} />
  }
}

function ErrorScreen({ error, full, onRetry }: { error: Error; full?: boolean; onRetry: () => void }) {
  const update = isChunkError(error)
  const reload = () => window.location.reload()
  return (
    <div className={cn('grid place-items-center gutter safe-x', full ? 'min-h-dvh bg-bg' : 'min-h-[60dvh]')}>
      <EmptyState
        tone={update ? 'neutral' : 'error'}
        icon={update ? <RefreshCw strokeWidth={1.25} /> : <TriangleAlert strokeWidth={1.25} />}
        title={update ? 'Nexus a été mis à jour' : 'Cette page a rencontré un problème'}
        message={update
          ? 'Recharge la page pour passer à la nouvelle version.'
          : <>Le détail a été envoyé au journal du serveur.<span className="block mt-1 font-mono text-caption text-label3 break-words">{error.message}</span></>}
        action={
          <div className="flex gap-2 justify-center">
            {!update && <Button onClick={onRetry}>Réessayer</Button>}
            <Button variant="primary" onClick={reload}>Recharger</Button>
          </div>
        }
      />
    </div>
  )
}
