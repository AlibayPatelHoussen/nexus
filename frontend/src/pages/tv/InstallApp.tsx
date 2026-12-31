import { useQuery } from '@tanstack/react-query'
import { ArrowDownToLine, ArrowLeft, ArrowRight, ArrowUp, Check, House, Lock, Tv, type LucideIcon } from 'lucide-react'
import type { Roku } from '@/services/tvService'
import { tvService } from '@/services/tvService'
import { useStreamToken } from '@/hooks/useStreamToken'
import { saveFile } from '@/utils/saveFile'
import { ListRow } from '@/components/ui/GroupedList'
import Button from '@/components/ui/Button'
import Skeleton from '@/components/ui/Skeleton'
import TextField from '@/components/ui/TextField'
import { serverError } from '@/utils/errorToast'
import { BY_ADDRESS, type useInstallApp } from './useInstallApp'

type Flow = ReturnType<typeof useInstallApp>

const STATE: Record<Roku['state'], string> = { ready: 'Prête', off: 'À préparer', away: 'Ne répond pas pour l’instant' }
const stateOf = (r: Roku) => (r.state !== 'ready' ? STATE[r.state] : r.app === 'old' ? 'Nouvelle version de l’app' : r.app ? 'App à jour' : STATE.ready)

/** « Installer l'app »: the Rokus found, what is left to do on the chosen one. The buttons belong to the sheet around it. */
export default function InstallApp({ flow, formId, onHand }: { flow: Flow; formId: string; onHand: () => void }) {
  const { rokus, roku, choice, error } = flow
  const errorOn = (field: 'password' | 'host') => (error?.on === field ? error.text : undefined)

  return (
    <form id={formId} className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); void flow.install() }}>
      <p className="text-callout text-label2">
        Nexus met l’app lui-même sur ta Roku, si elle est allumée et sur le même réseau que le serveur.
      </p>

      <div className="rounded-group bg-fill2 overflow-hidden" role="list" aria-label="Télévisions Roku" aria-busy={!rokus && !flow.isError}>
        {!rokus && !flow.isError && (
          <div className="flex items-center gap-3 px-4 min-h-row py-2">
            <Skeleton className="w-[26px] h-[26px]" /><Skeleton className="h-3 w-32" />
            <span className="sr-only">Recherche des Roku…</span>
          </div>
        )}
        {rokus?.map((r) => (
          <ListRow key={r.id} icon={<Tv strokeWidth={1.75} />} iconTone="gray" title={r.name} wrap subtitle={[r.model, stateOf(r)].filter(Boolean).join('\u00a0· ')}
            onClick={() => flow.pick(r.id)} accessory={<Tick on={choice === r.id} />} aria-pressed={choice === r.id} />
        ))}
        {(rokus || flow.isError) && (
          <ListRow title={rokus?.length ? 'Une autre, par son adresse' : 'Par son adresse'} subtitle={rokus?.length ? undefined : 'Aucune Roku trouvée sur le réseau'}
            onClick={() => flow.pick(BY_ADDRESS)} accessory={<Tick on={choice === BY_ADDRESS} />} aria-pressed={choice === BY_ADDRESS} />
        )}
      </div>

      {choice === BY_ADDRESS && (
        <TextField label="Adresse de la Roku" value={flow.host} onChange={(e) => flow.typeHost(e.target.value)} placeholder="192.168.1.25" inputMode="decimal"
          autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false} error={errorOn('host')}
          hint="Sur la télévision : Paramètres › Réseau › À propos." />
      )}
      {(flow.off || choice === BY_ADDRESS) && <Prepare name={roku?.name} follows={!!roku} />}
      {roku?.state === 'away' && !flow.off && <p className="text-callout text-label2" role="status">« {roku.name} » ne répond pas : allume-la.</p>}

      {flow.askPassword && (
        <TextField label="Mot de passe choisi sur la télévision" value={flow.password} onChange={(e) => flow.typePassword(e.target.value)}
          autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false} error={errorOn('password')} maxLength={200}
          hint="Celui que la Roku t’a fait inventer, pas celui de Nexus. Il est gardé pour les mises à jour." />
      )}
      {error?.on === 'form' && <p role="alert" className="text-subhead text-danger-text">{error.text}</p>}
      {flow.busy && <p role="status" className="text-subhead text-label2">Nexus envoie l’app à la Roku : quelques secondes, une minute au plus.</p>}

      <p className="text-subhead text-label2 text-balance">
        Une Roku ne garde qu’une app installée ainsi : une autre y serait remplacée.{' '}
        <Button variant="plain" size="small" className="min-w-0 px-0 min-h-0 align-baseline" onClick={onHand}>Installer à la main</Button>
      </p>
    </form>
  )
}

const Tick = ({ on }: { on: boolean }) => <Check className={on ? 'shrink-0 text-accent-text' : 'invisible shrink-0'} size={17} strokeWidth={2.5} aria-hidden="true" />

/** The remote control's keys that open a Roku's installer, a secret page of every one of them */
const RIGHT = { icon: ArrowRight, name: 'Droite' }, LEFT = { icon: ArrowLeft, name: 'Gauche' }
const KEYS: { icon: LucideIcon; name: string; times?: number }[][] = [
  [{ icon: House, name: 'Accueil', times: 3 }, { icon: ArrowUp, name: 'Haut', times: 2 }], [RIGHT, LEFT, RIGHT, LEFT, RIGHT],
]

function Step({ n, children }: { n: number; children: React.ReactNode }) {
  return (
    <li className="flex gap-3">
      <span className="shrink-0 w-6 h-6 rounded-full bg-fill grid place-items-center text-subhead font-semibold text-label tabular" aria-hidden="true">{n}</span>
      <div className="flex-1 min-w-0 pt-0.5 flex flex-col gap-2 text-callout text-label">{children}</div>
    </li>
  )
}

/** Once per television: its developer mode, which lets Nexus install an app */
function Prepare({ name, follows, children }: { name?: string; follows?: boolean; children?: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-3 rounded-group bg-fill2 px-4 py-3.5" aria-label="Préparer la télévision">
      <p className="text-subhead text-label2">
        {name ? <>À faire une seule fois sur <span className="text-label">{name}</span></> : 'À faire une seule fois sur la télévision'}{follows ? ' ; la suite s’affichera ici toute seule.' : '.'}
      </p>
      <ol className="flex flex-col gap-3.5 list-none">
        <Step n={1}>
          <p>Sur sa télécommande, dans l’ordre&nbsp;:</p>
          <div className="flex flex-col gap-1.5" role="img" aria-label={KEYS.flat().map((k) => k.name + (k.times ? ` ${k.times} fois` : '')).join(', ')}>
            {KEYS.map((line, n) => (
              <span key={n} className="flex gap-1.5">
                {line.map(({ icon: Icon, times }, i) => (
                  <span key={i} className="inline-flex items-center gap-1 h-8 min-w-8 px-2 justify-center rounded-pill bg-fill text-label">
                    <Icon size={16} strokeWidth={2} />{times && <span className="text-subhead font-semibold tabular">×{times}</span>}
                  </span>
                ))}
              </span>
            ))}
          </div>
        </Step>
        <Step n={2}><p>Choisis «&nbsp;Enable installer and restart&nbsp;», puis accepte.</p></Step>
        <Step n={3}><p>Invente un mot de passe, puis laisse la Roku redémarrer.</p></Step>
        {children}
      </ol>
    </section>
  )
}

/** Without Nexus' help (a « user » account, a television on another network than the server): the file, and where it goes */
export function InstallByHand() {
  const token = useStreamToken()
  const save = () => { if (token) saveFile({ url: tvService.fileUrl(token), name: 'nexus-roku.zip', type: 'application/zip', size: 700_000 }) }
  return (
    <div className="flex flex-col gap-4">
      <p className="text-callout text-label2">Avec un téléphone ou un ordinateur sur le même réseau que la télévision.</p>
      <Prepare>
        <Step n={4}>
          <p>Enregistre l’app sur cet appareil.</p>
          <Button className="self-start" icon={<ArrowDownToLine size={15} strokeWidth={2} />} disabled={!token} onClick={save}>nexus-roku.zip</Button>
        </Step>
        <Step n={5}><p>Dans un navigateur, ouvre l’adresse que la Roku a affichée à l’étape 2 (http://192.168…). Nom&nbsp;: rokudev, avec ton mot de passe.</p></Step>
        <Step n={6}><p>Choisis le fichier avec «&nbsp;Upload&nbsp;», puis «&nbsp;Install&nbsp;». Nexus s’ouvre sur la télévision.</p></Step>
      </Prepare>
    </div>
  )
}

/** An address, to type on the television (cut before a « / » when it is too long for the line) */
const Typed = ({ address }: { address: string }) => (
  <p className="self-start max-w-full rounded-control bg-fill px-3 py-2 text-headline tabular select-text break-words">
    {address.split('/').flatMap((part, n) => (n ? [<wbr key={n} />, `/${part}`] : part))}
  </p>
)

/** Android TV and Google TV: the television takes the app itself, at an address typed on it. */
export function InstallAndroid() {
  // A new one each time the sheet opens; not ready yet (GitHub is still building it): asked again
  const { data: address, error } = useQuery({
    queryKey: ['tv-app-address'], queryFn: tvService.androidAddress, staleTime: 50 * 60_000, gcTime: 0, retry: false,
    refetchOnWindowFocus: false, refetchInterval: ({ state }) => (state.error ? 30_000 : false),
  })
  return (
    <div className="flex flex-col gap-4">
      <p className="text-callout text-label2">Pour toutes les télévisions et les boîtiers Android TV ou Google TV.</p>
      <ol className="flex flex-col gap-3.5 list-none rounded-group bg-fill2 px-4 py-3.5" aria-label="Installer l’app sur la télévision">
        <Step n={1}><p>Sur la télévision, installe «&nbsp;Downloader&nbsp;» depuis le Play&nbsp;Store, puis ouvre-la.</p></Step>
        <Step n={2}>
          <p>Tape cette adresse, puis «&nbsp;Go&nbsp;»&nbsp;:</p>
          {address ? <Typed address={address} />
            : error ? <p role="alert" className="text-subhead text-danger-text">{serverError(error)}</p>
              : <Skeleton className="h-9 w-60 max-w-full" />}
        </Step>
        <Step n={3}><p>Choisis «&nbsp;Installer&nbsp;». La première fois, la télévision t’envoie dans ses paramètres&nbsp;: active «&nbsp;Downloader&nbsp;», puis reviens.</p></Step>
      </ol>
      <p className="text-subhead text-label2 text-balance">L’adresse sert pendant une heure. Ensuite, l’app se met à jour sans repasser par là.</p>
    </div>
  )
}

/** LG and Samsung: « Media Station X », a free app of their stores, opens Nexus once its address is typed there. */
export function InstallWeb() {
  const { data, error } = useQuery({ queryKey: ['tv-web-addresses'], queryFn: tvService.webAddresses, staleTime: Infinity, retry: false })
  const outside = data?.public, home = data?.home
  return (
    <div className="flex flex-col gap-4">
      <p className="text-callout text-label2">Pour les télévisions LG (2016 et après) et Samsung (2018 et après).</p>
      <ol className="flex flex-col gap-3.5 list-none rounded-group bg-fill2 px-4 py-3.5" aria-label="Installer l’app sur la télévision">
        <Step n={1}><p>Sur la télévision, installe «&nbsp;Media&nbsp;Station&nbsp;X&nbsp;» depuis son magasin d’applications, puis <span className="whitespace-nowrap">ouvre-la.</span></p></Step>
        <Step n={2}><p>Choisis «&nbsp;Settings&nbsp;», «&nbsp;Start Parameter&nbsp;», «&nbsp;Setup&nbsp;», puis «&nbsp;Continue&nbsp;».</p></Step>
        <Step n={3}>
          <p>Tape cette adresse{outside ? <>, puis appuie sur le <span className="whitespace-nowrap">cadenas <Lock className="inline align-[-2px]" size={15} strokeWidth={2} aria-hidden="true" />&nbsp;:</span></> : '\u00a0:'}</p>
          {data ? <Typed address={outside ?? home ?? window.location.host} />
            : error ? <p role="alert" className="text-subhead text-danger-text">{serverError(error)}</p>
              : <Skeleton className="h-9 w-48 max-w-full" />}
          {outside && home && <>
            <p className="text-subhead text-label2 text-balance">Télévision sur le même réseau que le serveur&nbsp;? Celle-ci est plus rapide, sans le cadenas&nbsp;:</p>
            <Typed address={home} />
          </>}
        </Step>
        <Step n={4}><p>Valide avec la <span className="whitespace-nowrap">coche <Check className="inline align-[-2px]" size={16} strokeWidth={2.25} aria-hidden="true" />,</span> puis «&nbsp;Yes&nbsp;»&nbsp;: Nexus s’ouvre.</p></Step>
      </ol>
      <p className="text-subhead text-label2 text-balance">
        Ensuite, Nexus s’ouvre dès que tu lances Media&nbsp;Station&nbsp;X. Si le magasin de ta télévision ne l’a pas, ouvre la même adresse dans le navigateur Internet de la télévision.
      </p>
    </div>
  )
}
