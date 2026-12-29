import { useNavigate, useSearchParams } from 'react-router-dom'
import Button from '@/components/ui/Button'
import toast from 'react-hot-toast'
import TvConnect from './TvConnect'
import { useTvConnect } from './useTvConnect'

/**
 * /tv?code=47K29P: what the QR code of a television opens on the phone. Which television it is, then « Connecter »
 * (never by itself: the address may come from someone else). Without a code, or with an old one, it is typed.
 */
export default function TvPage() {
  const navigate = useNavigate()
  const [params] = useSearchParams()
  const flow = useTvConnect(params.get('code') ?? '')
  const home = () => navigate('/', { replace: true })

  async function refuse() {
    if (!(await flow.answer(false))) return
    toast('Télévision refusée.')
    home()
  }

  return (
    <main className="min-h-dvh grid place-items-center bg-bg px-4 safe-x" style={{ paddingTop: 'env(safe-area-inset-top, 0px)', paddingBottom: 'env(safe-area-inset-bottom, 0px)' }}>
      <div className="w-full max-w-[360px] flex flex-col gap-8 py-8" style={{ animation: 'nx-fade-in 250ms var(--ease-out) both' }}>
        <TvConnect flow={flow} heading="h1" />
        <div className="flex flex-col gap-2">
          {flow.done ? <Button variant="primary" size="large" onClick={home}>Ouvrir Nexus ici</Button>
            : flow.tv ? <>
              <Button variant="primary" size="large" loading={flow.busy === 'connect'} disabled={!!flow.busy} onClick={() => void flow.answer(true)}>Connecter</Button>
              <Button variant="plain" size="large" loading={flow.busy === 'refuse'} disabled={!!flow.busy} onClick={() => void refuse()}>Refuser</Button>
            </> : <Button variant="plain" size="large" onClick={home}>Annuler</Button>}
        </div>
      </div>
    </main>
  )
}
