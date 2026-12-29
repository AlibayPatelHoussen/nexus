import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import toast from 'react-hot-toast'
import { Plus, Tv } from 'lucide-react'
import { tvService, type Television } from '@/services/tvService'
import { useShell } from '@/components/shell/shellContext'
import { Group, ListRow } from '@/components/ui/GroupedList'
import Sheet from '@/components/ui/Sheet'
import Button from '@/components/ui/Button'
import { SkeletonRows } from '@/components/ui/Skeleton'
import EmptyState from '@/components/ui/EmptyState'
import { useConfirm } from '@/components/ui/useConfirm'
import TvConnect from '@/pages/tv/TvConnect'
import { TVS_KEY, useTvConnect } from '@/pages/tv/useTvConnect'
import { serverError } from '@/utils/errorToast'
import { formatWhen } from '@/utils'

const PLATFORM = { roku: 'Roku', android: 'Google TV / Android TV' } as const

/** Réglages › Télévision: the televisions of this account, one more connected with the code it shows. */
export default function TelevisionGroup() {
  const { data: tvs, isError } = useQuery({ queryKey: TVS_KEY, queryFn: tvService.list })
  // `n`: a sheet of its own each time, nothing left of the last one
  const [sheet, setSheet] = useState({ open: false, n: 0 })

  return (
    <>
      <Group
        id="television"
        header="Télévision"
        footer="L’app Nexus de ta télévision affiche un code : saisis-le ici, ou scanne-le avec l’appareil photo. Elle n’ouvre que les médias et l’IPTV."
      >
        {isError ? (
          <EmptyState className="py-8" title="Télévisions indisponibles" message="Le serveur n’a pas répondu. Réessaie dans un instant." />
        ) : !tvs ? <SkeletonRows rows={1} /> : tvs.map((tv) => <TvRow key={tv.id} tv={tv} />)}
        <ListRow title={<span className="text-accent-text">Connecter une télévision…</span>} icon={<Plus strokeWidth={2} />}
          onClick={() => setSheet((s) => ({ open: true, n: s.n + 1 }))} />
      </Group>
      <ConnectSheet key={sheet.n} open={sheet.open} onClose={() => setSheet((s) => ({ ...s, open: false }))} />
    </>
  )
}

function TvRow({ tv }: { tv: Television }) {
  const qc = useQueryClient()
  const confirm = useConfirm()
  const [busy, setBusy] = useState(false)

  async function disconnect() {
    const ok = await confirm({
      title: `Déconnecter « ${tv.name} » ?`,
      message: 'Cette télévision affichera de nouveau un code. Ta liste et ta progression restent dans Nexus.',
      confirmLabel: 'Déconnecter', danger: true,
    })
    if (!ok) return
    setBusy(true)
    try {
      await tvService.disconnect(tv.id)
      await qc.invalidateQueries({ queryKey: TVS_KEY })
      toast.success('Télévision déconnectée')
    } catch (err) { toast.error(serverError(err)) }
    finally { setBusy(false) }
  }

  return (
    <ListRow
      icon={<Tv strokeWidth={1.75} />} iconTone="gray" title={tv.name} wrap
      // (a place only when it is not here)
      subtitle={[tv.model ?? PLATFORM[tv.platform], tv.location === 'Réseau local' ? null : tv.location, formatWhen(tv.lastActiveAt)].filter(Boolean).join('\u00a0· ')}
    >
      <Button size="small" variant="destructive" loading={busy} onClick={() => void disconnect()} aria-label={`Déconnecter ${tv.name}`}>Déconnecter</Button>
    </ListRow>
  )
}

function ConnectSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const flow = useTvConnect()
  const phone = useShell().device === 'phone'
  const refuse = async () => { if (await flow.answer(false)) { toast('Télévision refusée.'); onClose() } }
  const connect = { loading: flow.busy === 'connect', disabled: !!flow.busy, onClick: () => void flow.answer(true) }
  const no = { loading: flow.busy === 'refuse', disabled: !!flow.busy, onClick: () => void refuse() }
  const cancel = <Button variant={phone ? 'plain' : 'secondary'} onClick={onClose}>Annuler</Button>

  return (
    <Sheet
      open={open} onClose={onClose} size="sm" title="Télévision"
      dismissible={!flow.busy || flow.busy === 'look'}
      phoneHeader={flow.done ? { right: <Button variant="plain" className="font-semibold" onClick={onClose}>OK</Button> }
        : flow.tv ? { left: <Button variant="plain" {...no}>Refuser</Button>, right: <Button variant="plain" className="font-semibold" {...connect}>Connecter</Button> }
          : { left: cancel }}
      footer={phone ? undefined : flow.done ? <Button variant="primary" onClick={onClose}>OK</Button>
        : flow.tv ? <><Button {...no}>Refuser</Button><Button variant="primary" {...connect}>Connecter</Button></>
          : cancel}
    >
      <div className="py-2"><TvConnect flow={flow} heading="h3" /></div>
    </Sheet>
  )
}
