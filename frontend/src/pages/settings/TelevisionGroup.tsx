import { useEffect, useId, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import toast from 'react-hot-toast'
import { ArrowDownToLine, Plus, Tv } from 'lucide-react'
import { tvService, type Television, type TvPlatform } from '@/services/tvService'
import { useAuthStore } from '@/stores/authStore'
import { useShell } from '@/components/shell/shellContext'
import { Group, ListRow } from '@/components/ui/GroupedList'
import SegmentedControl from '@/components/ui/SegmentedControl'
import Sheet from '@/components/ui/Sheet'
import Button from '@/components/ui/Button'
import { SkeletonRows } from '@/components/ui/Skeleton'
import EmptyState from '@/components/ui/EmptyState'
import { useConfirm } from '@/components/ui/useConfirm'
import InstallApp, { InstallAndroid, InstallByHand, InstallWeb } from '@/pages/tv/InstallApp'
import TvConnect from '@/pages/tv/TvConnect'
import { useInstallApp } from '@/pages/tv/useInstallApp'
import { TVS_KEY, useTvConnect } from '@/pages/tv/useTvConnect'
import { serverError } from '@/utils/errorToast'
import { formatWhen } from '@/utils'

const PLATFORM: Record<TvPlatform, string> = { roku: 'Roku', android: 'Android TV', web: 'LG/Samsung TV' }
const PLATFORMS = (['roku', 'android', 'web'] as const).map((value) => ({ value, label: PLATFORM[value] }))

/** Réglages › Télévision: the televisions of this account, one more connected with the code it shows, the app put on one. */
export default function TelevisionGroup() {
  const { data: tvs, isError } = useQuery({ queryKey: TVS_KEY, queryFn: tvService.list })
  // `n`: a sheet of its own each time, nothing left of the last one
  const [sheet, setSheet] = useState({ open: false, install: false, n: 0 })
  const show = (install: boolean) => setSheet((s) => ({ open: true, install, n: s.n + 1 }))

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
          onClick={() => show(false)} />
        <ListRow title={<span className="text-accent-text">Installer l’app sur une télévision…</span>} icon={<ArrowDownToLine strokeWidth={2} />} onClick={() => show(true)} />
      </Group>
      <TvSheet key={sheet.n} install={sheet.install} open={sheet.open} onClose={() => setSheet((s) => ({ ...s, open: false }))} />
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

/** A television's code; before it, « Installer l'app »: on a Roku by Nexus itself (admins) or by hand, on the others by the television. */
function TvSheet({ install, open, onClose }: { install: boolean; open: boolean; onClose: () => void }) {
  const flow = useTvConnect()
  const phone = useShell().device === 'phone'
  const admin = useAuthStore((s) => s.user?.role === 'admin')
  const [on, setOn] = useState<TvPlatform>('roku')
  const [hand, setHand] = useState(install && !admin)
  const [step, setStep] = useState<'install' | 'code'>(install ? 'install' : 'code')
  const byNexus = on === 'roku' && !hand
  const app = useInstallApp(open && step === 'install' && byNexus)
  const formId = useId()
  const refuse = async () => { if (await flow.answer(false)) { toast('Télévision refusée.'); onClose() } }

  // A new version on a television that has the app already: it opens again by itself, no code
  const known = !!app.roku?.app
  useEffect(() => {
    if (!app.done) return
    if (known) { toast.success(`Nexus est à jour sur « ${app.done} »`); onClose() } else setStep('code')
    // (once, when the installation ends)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [app.done])

  const connect = { loading: flow.busy === 'connect', disabled: !!flow.busy, onClick: () => void flow.answer(true) }
  const no = { loading: flow.busy === 'refuse', disabled: !!flow.busy, onClick: () => void refuse() }
  const cancel = <Button variant={phone ? 'plain' : 'secondary'} onClick={onClose} disabled={app.busy}>Annuler</Button>
  const strong = phone ? { variant: 'plain', className: 'font-semibold' } as const : { variant: 'primary' } as const
  const right = step === 'install' ? (!byNexus
    ? <Button {...strong} onClick={() => setStep('code')}>Suivant</Button>
    : <Button {...strong} type="submit" form={formId} loading={app.busy} disabled={!app.ready}>{app.roku?.app === 'old' ? 'Mettre à jour' : app.roku?.app ? 'Réinstaller' : 'Installer'}</Button>)
    : flow.done ? <Button {...strong} onClick={onClose}>OK</Button>
      : flow.tv ? <Button {...strong} {...connect}>Connecter</Button> : undefined
  const left = step === 'code' && flow.done ? undefined : step === 'code' && flow.tv ? <Button variant={phone ? 'plain' : 'secondary'} {...no}>Refuser</Button> : cancel

  return (
    <Sheet
      open={open} onClose={onClose} size="sm" title={step === 'install' ? 'App pour la télévision' : 'Télévision'}
      dismissible={!app.busy && (!flow.busy || flow.busy === 'look')}
      phoneHeader={{ left, right }}
      footer={phone ? undefined : <>{left}{right}</>}
    >
      {step === 'install' ? (
        <div className="flex flex-col gap-4">
          {!app.busy && <SegmentedControl full dense={phone} label="Télévision" value={on} onChange={setOn} options={PLATFORMS} />}
          {on === 'android' ? <InstallAndroid /> : on === 'web' ? <InstallWeb /> : hand ? <InstallByHand /> : <InstallApp flow={app} formId={formId} onHand={() => setHand(true)} />}
        </div>
      ) : (
        <div className="py-2">
          <TvConnect flow={flow} heading="h3" intro={app.done ? `L’app est sur « ${app.done} » : saisis le code qu’elle affiche en s’ouvrant.` : undefined} />
        </div>
      )}
    </Sheet>
  )
}
