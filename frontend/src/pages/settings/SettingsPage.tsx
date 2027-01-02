import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import toast from 'react-hot-toast'
import { FRONTEND_COMMIT, getServerHealth, isBackendOutdated } from '@/services/versionService'
import { useAuthStore } from '@/stores/authStore'
import { authService } from '@/services/authService'
import { mediaService } from '@/services/mediaService'
import Page from '@/components/shell/Page'
import { useShell } from '@/components/shell/shellContext'
import { Group, ListRow } from '@/components/ui/GroupedList'
import SegmentedControl from '@/components/ui/SegmentedControl'
import Button from '@/components/ui/Button'
import { PasswordEye } from '@/components/ui/PasswordField'
import { useConfirm } from '@/components/ui/useConfirm'
import type { Appearance } from '@/types'
import NotificationsGroup from './NotificationsGroup'
import RenameRows from './RenameRows'
import ParallelRow from './ParallelRow'
import SiteRows from './SiteRows'
import TwoFactorGroup from './TwoFactorGroup'
import TelevisionGroup from './TelevisionGroup'
import ServerGroup from './ServerGroup'
import { useAccess } from '@/components/shell/access'
import { ACCESS_LABEL } from '@/services/usersService'
import { DevicesGroup, SignInsGroup, UsersGroup } from './AccountsGroups'
import { serverError } from '@/utils/errorToast'
import { cn, formatDay } from '@/utils'

export default function SettingsPage() {
  const user = useAuthStore((s) => s.user)
  const appearance = useAuthStore((s) => s.appearance)
  const setAppearance = useAuthStore((s) => s.setAppearance)
  const logout = useAuthStore((s) => s.logout)
  const navigate = useNavigate()
  const confirm = useConfirm()
  const { device } = useShell()
  const phone = device === 'phone'
  // « user » accounts: everything but the server (accounts, devices, journal, version); without the
  // media (« IPTV seulement », the IPTV's address): the account and its appearance only
  const isAdmin = user?.role === 'admin'
  const access = useAccess()
  const [scanning, setScanning] = useState(false)
  const [pruning, setPruning] = useState(false)

  async function handleScan() {
    setScanning(true)
    try {
      await mediaService.scanAll()
      toast.success('Analyse lancée : les nouveaux titres apparaissent dans quelques instants.')
    } catch { toast.error('L’analyse n’a pas pu démarrer.') }
    finally { setScanning(false) }
  }

  // What is missing first: the number is in the question, a disk that looks absent is said
  async function handlePrune() {
    setPruning(true)
    try {
      const { missing, total, absent } = await mediaService.getMissing()
      if (!missing) { toast.success('Aucun fichier manquant : rien à retirer.'); return }
      const titles = `${missing} titre${missing > 1 ? 's' : ''}`
      const ok = await confirm({
        title: `Retirer ${titles} ?`,
        message: absent
          ? `${titles} sur ${total} : le disque des médias est peut-être débranché. Dans ce cas, annule : tout reviendra avec lui. Sinon, ils quittent la bibliothèque ; Nexus retient ce que chacun en a vu.`
          : `${missing > 1 ? 'Leurs fichiers n’existent' : 'Son fichier n’existe'} plus sur le disque. Nexus retient ce que chacun a vu de ${missing > 1 ? 'ces titres' : 'ce titre'}, au cas où ${missing > 1 ? 'ils reviendraient' : 'il reviendrait'}.`,
        confirmLabel: 'Retirer',
        danger: true,
      })
      if (!ok) return
      const { removed, kept } = await mediaService.prune(missing)
      if (kept) toast.error('D’autres fichiers viennent de disparaître du disque : ces titres-là restent dans Nexus. Relance le nettoyage si c’est normal.', { duration: 10_000 })
      else toast.success(`${removed} titre${removed > 1 ? 's' : ''} retiré${removed > 1 ? 's' : ''} de la bibliothèque.`)
    } catch { toast.error('Le nettoyage a échoué.') }
    finally { setPruning(false) }
  }

  async function handleLogout() {
    const ok = await confirm({ title: 'Se déconnecter ?', message: 'Tu devras saisir à nouveau ton mot de passe sur cet appareil.', confirmLabel: 'Se déconnecter', danger: true })
    if (!ok) return
    logout()
    navigate('/login', { replace: true })
  }

  return (
    <Page title="Réglages" narrow>
      <div className="flex flex-col gap-8 max-w-[680px] mx-auto">
        {/* Account */}
        <Group>
          <div role="listitem" className="nx-row relative flex items-center gap-3.5 px-4 py-3">
            <span className="w-12 h-12 rounded-full bg-fill grid place-items-center text-[20px] font-semibold text-label2 shrink-0" aria-hidden="true">
              {user?.username?.[0]?.toUpperCase() ?? '?'}
            </span>
            <span className="min-w-0">
              <span className="block text-headline text-label truncate">{user?.username}</span>
              <span className="block text-subhead text-label2 truncate">{user?.email && `${user.email} · `}{isAdmin ? 'Administrateur' : ACCESS_LABEL[user?.canMedia === false ? 'iptv' : user?.canIptv === false ? 'media' : 'all']}</span>
              {user?.expiresAt && <span className="block text-subhead text-label2 truncate">Compte ouvert jusqu’au {formatDay(user.expiresAt)}</span>}
            </span>
          </div>
        </Group>

        <Group header="Apparence" footer="Auto suit le réglage clair ou sombre de l’appareil. Ce choix est propre à cet appareil.">
          <div role="listitem" className="nx-row relative flex items-center justify-between gap-3 px-4 min-h-row py-2">
            {!phone && <span className="text-label">Apparence</span>}
            <SegmentedControl<Appearance>
              label="Apparence"
              value={appearance}
              onChange={setAppearance}
              full={phone}
              options={[
                { value: 'auto', label: 'Auto' },
                { value: 'light', label: 'Clair' },
                { value: 'dark', label: 'Sombre' },
              ]}
            />
          </div>
        </Group>

        <TelevisionGroup />

        {/* The files on the server: admins */}
        {isAdmin && access.media && <Group header="Bibliothèque">
          <ListRow wrap title="Analyser les médias" subtitle="Ajoute les fichiers trouvés dans les dossiers de la bibliothèque.">
            <Button size="small" loading={scanning} onClick={handleScan}>Analyser</Button>
          </ListRow>
          <ListRow wrap title="Nettoyer la bibliothèque" subtitle="Retire les titres dont le fichier n’existe plus.">
            <Button size="small" variant="destructive" loading={pruning} onClick={handlePrune}>Nettoyer…</Button>
          </ListRow>
          <RenameRows />
          <ParallelRow />
          <SiteRows name="films" />
          <SiteRows name="movix" />
        </Group>}

        {/* The machine itself: admins */}
        {isAdmin && !access.iptvHost && <ServerGroup />}

        {/* Notifications: the downloads (and, for admins, new devices): with the media */}
        {access.media && <NotificationsGroup />}
        {isAdmin && !access.iptvHost && (
          <>
            <UsersGroup />
            <DevicesGroup />
            <SignInsGroup />
          </>
        )}
        <UsernameGroup />
        <PasswordGroup />
        <TwoFactorGroup />
        {isAdmin && !access.iptvHost && <VersionGroup />}

        <Group>
          <ListRow title="Se déconnecter" destructive onClick={handleLogout} className="justify-center [&>span]:text-center" />
        </Group>
      </div>
    </Page>
  )
}

/** A field in a list: its name on the left, what is typed on the right */
const ROW = 'nx-row relative flex items-center gap-3 px-4 min-h-row'
const ROW_LABEL = 'w-[120px] max-md:w-[110px] shrink-0 text-label'
const ROW_INPUT = 'flex-1 min-w-0 bg-transparent outline-hidden text-label placeholder:text-label3 py-2'

interface PasswordRowProps {
  id:           string
  label:        string
  /** What the eye shows, for screen readers */
  what?:        string
  value:        string
  onChange:     (value: string) => void
  autoComplete: 'current-password' | 'new-password'
  /** Id of the message when it was refused */
  error?:       string
}

/** A password to type in a list, with its eye. */
function PasswordRow({ id, label, what, value, onChange, autoComplete, error }: PasswordRowProps) {
  const [shown, setShown] = useState(false)
  return (
    <div role="listitem" className={ROW}>
      <label htmlFor={id} className={ROW_LABEL}>{label}</label>
      <input
        id={id} type={shown ? 'text' : 'password'} autoComplete={autoComplete} autoCapitalize="none" autoCorrect="off" spellCheck={false}
        value={value} onChange={(e) => onChange(e.target.value)} required placeholder="Requis"
        // Longer than the row (iPhone): « … » once shown. Microsoft Edge's own eye: not beside this one
        className={cn(ROW_INPUT, '[&::-ms-reveal]:hidden', shown && 'text-ellipsis')}
        aria-invalid={!!error || undefined} aria-describedby={error}
      />
      {/* The icon ends where the rows' text does, whatever the size of the button around it */}
      <PasswordEye shown={shown} onToggle={() => setShown((s) => !s)} what={what}
        className="shrink-0 size-[calc(var(--row-h)-6px)] -mx-[calc((var(--row-h)-22px)/2)] md:[&>svg]:size-[16px] max-md:size-[44px] max-md:-mx-[13px]" />
    </div>
  )
}

const USERNAME_RE = /^[a-zA-Z0-9_-]{3,50}$/

function UsernameGroup() {
  const user = useAuthStore((s) => s.user)
  const setAuth = useAuthStore((s) => s.setAuth)
  const [name, setName] = useState(user?.username ?? '')
  const [password, setPassword] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const trimmed = name.trim()
  const changed = !!trimmed && trimmed !== user?.username

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    if (!USERNAME_RE.test(trimmed)) { setError('3 à 50 caractères : lettres, chiffres, _ et - (sans espace ni accent).'); return }
    setSaving(true); setError(null)
    try {
      const res = await authService.changeUsername(trimmed, password)
      setAuth(res.user, res.accessToken)
      toast.success('Nom d’utilisateur modifié')
      setName(res.user.username); setPassword('')
    } catch (err) {
      const status = (err as { response?: { status?: number } })?.response?.status
      setError(status === 409 ? 'Ce nom d’utilisateur est déjà pris.'
        : status === 401 ? 'Le mot de passe est incorrect.'
        : status === 422 ? '3 à 50 caractères : lettres, chiffres, _ et - (sans espace ni accent).'
        : status === 429 ? serverError(err)
        : 'Impossible de modifier le nom d’utilisateur.')
    } finally { setSaving(false) }
  }

  const described = error ? 'username-error' : undefined
  return (
    <form onSubmit={submit} aria-labelledby="username-h">
      <Group id="username" header="Nom d’utilisateur" footer="Sert à te connecter. Ton mot de passe est demandé pour le changer.">
        <div role="listitem" className={ROW}>
          <label htmlFor="user-name" className={ROW_LABEL}>Nom</label>
          <input
            id="user-name" type="text" autoComplete="username" autoCapitalize="none" autoCorrect="off" spellCheck={false}
            value={name} onChange={(e) => { setName(e.target.value); setError(null) }} required maxLength={50}
            className={ROW_INPUT} aria-invalid={!!error || undefined} aria-describedby={described}
          />
        </div>
        {changed && (
          <PasswordRow id="user-pwd" label="Mot de passe" autoComplete="current-password" value={password}
            onChange={(v) => { setPassword(v); setError(null) }} error={described} />
        )}
      </Group>
      {error && <p id="username-error" role="alert" className="text-subhead text-danger-text px-4 pt-2">{error}</p>}
      {changed && (
        <div className="flex justify-end px-1 pt-3">
          <Button type="submit" variant="primary" loading={saving} disabled={!password} className="max-md:w-full max-md:min-h-[44px]">
            Modifier le nom d’utilisateur
          </Button>
        </div>
      )}
    </form>
  )
}

function PasswordGroup() {
  const [current, setCurrent] = useState('')
  const [next, setNext] = useState('')
  const [again, setAgain] = useState('')
  // One more after each change: the fields start again, hidden
  const [round, setRound] = useState(0)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    if (next.length < 8) { setError('Le nouveau mot de passe doit faire au moins 8 caractères.'); return }
    if (new TextEncoder().encode(next).length > 72) { setError('Le nouveau mot de passe doit faire 72 caractères au plus.'); return }
    if (next !== again) { setError('Les deux nouveaux mots de passe ne sont pas identiques.'); return }
    if (!/[a-z]/.test(next) || !/[A-Z]/.test(next) || !/\d/.test(next)) { setError('Le nouveau mot de passe doit contenir une majuscule, une minuscule et un chiffre.'); return }
    setSaving(true); setError(null)
    try {
      await authService.changePassword(current, next)
      toast.success('Mot de passe mis à jour. Tes autres appareils sont déconnectés.')
      setCurrent(''); setNext(''); setAgain(''); setRound((r) => r + 1)
    } catch (err) {
      const status = (err as { response?: { status?: number } })?.response?.status
      setError(status === 401 ? 'Le mot de passe actuel est incorrect.' : status === 429 ? serverError(err) : 'Impossible de modifier le mot de passe.')
    } finally { setSaving(false) }
  }

  const typed = (set: (v: string) => void) => (v: string) => { set(v); setError(null) }
  const described = error ? 'password-error' : undefined
  return (
    <form onSubmit={submit} aria-labelledby="password-h">
      <Group key={round} id="password" header="Mot de passe" footer="Changer le mot de passe déconnecte tes autres appareils.">
        <PasswordRow id="pwd-current" label="Actuel" what="le mot de passe actuel" autoComplete="current-password"
          value={current} onChange={typed(setCurrent)} error={described} />
        <PasswordRow id="pwd-new" label="Nouveau" what="le nouveau mot de passe" autoComplete="new-password"
          value={next} onChange={typed(setNext)} error={described} />
        <PasswordRow id="pwd-again" label="Confirmer" what="la confirmation" autoComplete="new-password"
          value={again} onChange={typed(setAgain)} error={described} />
      </Group>
      {error && <p id="password-error" role="alert" className="text-subhead text-danger-text px-4 pt-2">{error}</p>}
      <div className="flex justify-end px-1 pt-3">
        <Button type="submit" variant="primary" loading={saving} disabled={!current || !next || !again} className="max-md:w-full max-md:min-h-[44px]">
          Modifier le mot de passe
        </Button>
      </div>
    </form>
  )
}

function VersionGroup() {
  const { data, isError } = useQuery({ queryKey: ['server-health'], queryFn: getServerHealth, staleTime: 60_000, retry: 1 })
  const outdated = isBackendOutdated(data)
  return (
    <Group
      header="Version"
      footer={outdated ? 'Le serveur n’exécute pas la même version que l’interface. Sur le serveur, lance bash scripts/deploy.sh.' : undefined}
    >
      <ListRow title="Interface" detail={<span className="font-mono">{FRONTEND_COMMIT}</span>} />
      <ListRow
        title="Serveur"
        status={outdated ? 'warn' : undefined}
        detail={<span className="font-mono">{isError ? 'injoignable' : data?.build?.commit ?? (data ? 'ancienne version' : '…')}</span>}
      />
      {data?.startedAt && <ListRow title="Démarré le" detail={new Date(data.startedAt).toLocaleString('fr-FR', { dateStyle: 'medium', timeStyle: 'short' })} />}
    </Group>
  )
}
