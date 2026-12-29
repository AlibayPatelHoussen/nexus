import { Check, TriangleAlert, Tv } from 'lucide-react'
import { useAuthStore } from '@/stores/authStore'
import CodeField from './CodeField'
import { showCode } from './tvCode'
import type { useTvConnect } from './useTvConnect'

type Flow = ReturnType<typeof useTvConnect>

/** What is said and asked while a television is connected; the buttons belong to the sheet or the page around it. */
export default function TvConnect({ flow, heading: H, intro }: { flow: Flow; heading: 'h1' | 'h3'; intro?: string }) {
  const user = useAuthStore((s) => s.user)
  const { tv, done } = flow
  // What the account has, whatever the address this page is opened at (the IPTV's own one)
  const opens = user?.canMedia === false ? 'l’IPTV' : user?.canIptv === false ? 'les médias' : 'les médias et l’IPTV'

  if (done) {
    return (
      <div className="flex flex-col items-center text-center gap-2" role="status">
        <span className="w-[72px] h-[72px] mb-2 rounded-full bg-ok grid place-items-center text-white" aria-hidden="true"><Check size={38} strokeWidth={2.5} /></span>
        <H className="text-title font-semibold text-label text-balance">C’est fait</H>
        <p className="text-callout text-label">{done}</p>
        <p className="text-callout text-label2 text-balance">Regarde ta télévision : Nexus s’y ouvre dans quelques secondes.</p>
      </div>
    )
  }

  if (tv) {
    return (
      <div className="flex flex-col items-center text-center gap-2">
        <span className="w-[72px] h-[72px] mb-2 rounded-card bg-fill grid place-items-center text-label" aria-hidden="true"><Tv size={36} strokeWidth={1.75} /></span>
        <H className="text-title font-semibold text-label text-balance">Connecter cette télévision ?</H>
        <p className="text-callout text-label">{tv.name}</p>
        <p className="text-subhead text-label2">Elle affiche le code <span className="text-label font-semibold tabular whitespace-nowrap">{showCode(tv.code)}</span></p>
        <p className="text-callout text-label2 text-balance mt-2">
          Elle ouvrira {opens} avec ton compte{user ? <> <span className="text-label">{user.username}</span></> : ''}, et rien d’autre de Nexus.
        </p>
        {!tv.near && (
          <p className="flex items-start gap-2.5 text-left text-subhead text-label rounded-group bg-fill2 px-4 py-3 mt-2">
            <TriangleAlert className="shrink-0 text-warn-text mt-0.5" size={18} strokeWidth={2} aria-hidden="true" />
            <span>Elle n’est pas sur le même réseau que cet appareil{tv.location ? ` (${tv.location})` : ''}. Continue seulement si c’est toi qui viens d’y ouvrir Nexus.</span>
          </p>
        )}
        {flow.error && <p role="alert" className="text-subhead text-danger-text">{flow.error}</p>}
      </div>
    )
  }

  return (
    <div className="flex flex-col items-center text-center gap-5">
      <div className="flex flex-col gap-1.5">
        {H === 'h1' && <H className="text-title font-semibold text-label">Connecter une télévision</H>}
        <p className="text-callout text-label2 text-balance">{intro ?? 'Ouvre Nexus sur ta télévision, puis saisis le code qu’elle affiche.'}</p>
      </div>
      <CodeField ref={flow.field} value={flow.code} onChange={flow.type} error={flow.error} disabled={flow.busy === 'look'} autoFocus />
    </div>
  )
}
