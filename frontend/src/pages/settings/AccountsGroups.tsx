import { useId, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import toast from 'react-hot-toast'
import { isAxiosError } from 'axios'
import { CheckCircle2, Laptop, Smartphone, Tablet, Trash2, Tv, UserPlus, XCircle, type LucideIcon } from 'lucide-react'
import {
  ACCESS_LABEL, DURATIONS, SIGN_IN_REASON, endOf, endOfDay, firstEndDay, usersService,
  type Account, type AccountAccess, type DeviceSession, type Duration, type SignInEvent,
} from '@/services/usersService'
import { useContextMenu } from '@/components/ui/useContextMenu'
import { useAuthStore } from '@/stores/authStore'
import { useShell } from '@/components/shell/shellContext'
import { Group, ListRow } from '@/components/ui/GroupedList'
import Sheet from '@/components/ui/Sheet'
import Button from '@/components/ui/Button'
import TextField from '@/components/ui/TextField'
import PasswordField from '@/components/ui/PasswordField'
import SegmentedControl from '@/components/ui/SegmentedControl'
import { SkeletonRows } from '@/components/ui/Skeleton'
import EmptyState from '@/components/ui/EmptyState'
import { useConfirm } from '@/components/ui/useConfirm'
import { formatDay, formatWhen } from '@/utils'

/**
 * Réglages (admins): Utilisateurs (« user » accounts, for a limited time or not), Appareils
 * connectés (every signed-in device, « Déconnecter ») and Journal des connexions.
 */

const errorOf = (err: unknown, fallback: string) =>
  (isAxiosError(err) ? (err.response?.data as { error?: string } | undefined)?.error : undefined) ?? fallback

/** Television, iPhone, iPad or computer, from « iPhone · Safari ». */
function deviceIcon({ device, tv }: Pick<DeviceSession, 'device' | 'tv'>): LucideIcon {
  if (tv) return Tv
  if (/^(iPhone|iPod|Android)/.test(device)) return Smartphone
  if (/^iPad/.test(device)) return Tablet
  return Laptop
}

const roleLabel = (a: Pick<Account, 'role'>) => (a.role === 'admin' ? 'Administrateur' : 'Utilisateur')

/** « jusqu’au 15 nov. 2027 », « expiré le 3 mars 2026 », or nothing. */
function expiryLabel(a: Pick<Account, 'expiresAt' | 'expired'>): string | null {
  if (!a.expiresAt) return null
  return a.expired ? `expiré le ${formatDay(a.expiresAt)}` : `jusqu’au ${formatDay(a.expiresAt)}`
}

/** The access control: « Médias + IPTV », « Médias », « IPTV » (short enough for an iPhone). */
const ACCESS_OPTIONS: { value: AccountAccess; label: string }[] = [
  { value: 'all', label: 'Médias + IPTV' }, { value: 'media', label: 'Médias' }, { value: 'iptv', label: 'IPTV' },
]
const ACCESS_NOTE: Record<AccountAccess, string> = {
  all: 'Films, séries, animes, manga, ses téléchargements et l’IPTV.',
  media: 'Films, séries, animes, manga et ses téléchargements, sans l’IPTV.',
  iptv: 'L’IPTV seulement : le compte s’ouvre à l’adresse de l’IPTV (IPTV › Paramètres).',
}

/** The server's rule: 8 to 72 characters (bcrypt reads 72 bytes), a capital, a small letter and a digit */
const passwordOk = (p: string) =>
  p.length >= 8 && new TextEncoder().encode(p).length <= 72 && /[a-z]/.test(p) && /[A-Z]/.test(p) && /\d/.test(p)

/** A password chosen for someone else: its rule under it, its eye to read it before giving it. */
function ChosenPassword({ value, onChange, ...field }: { value: string; onChange: (v: string) => void; label: string; hideLabel?: boolean; autoFocus?: boolean }) {
  return (
    <PasswordField {...field} value={value} onChange={(e) => onChange(e.target.value)} autoComplete="new-password"
      hint="Au moins 8 caractères, avec une majuscule, une minuscule et un chiffre"
      error={value && !passwordOk(value) ? '8 à 72 caractères, avec une majuscule, une minuscule et un chiffre.' : undefined} />
  )
}

const placeOf = (s: { location: string | null; ip: string | null }) => s.location ?? s.ip ?? 'Lieu inconnu'

/* ── Utilisateurs ────────────────────────────────────────────────────────── */

export function UsersGroup() {
  const { data: accounts, isError } = useQuery({ queryKey: ['accounts'], queryFn: usersService.list, refetchInterval: 60_000 })
  const [adding, setAdding] = useState(false)
  const [openId, setOpenId] = useState<string | null>(null)
  const open = accounts?.find((a) => a.id === openId) ?? null

  return (
    <>
      <Group
        id="utilisateurs"
        header="Utilisateurs"
        footer={<>Un compte « Utilisateur » a, selon son accès, les médias (films, séries, manga, ses téléchargements, le stockage) et l’IPTV. Les comptes administrateur se créent dans le terminal : <code className="font-mono">bash scripts/create-admin.sh</code></>}
      >
        {isError ? (
          <EmptyState className="py-8" title="Comptes indisponibles" message="Le serveur n’a pas répondu. Réessaie dans un instant." />
        ) : !accounts ? <SkeletonRows rows={2} /> : accounts.map((a) => (
          <ListRow
            key={a.id}
            title={a.username}
            subtitle={[roleLabel(a), a.role === 'user' ? ACCESS_LABEL[a.access] : null, expiryLabel(a)].filter(Boolean).join(' · ')}
            status={a.expired ? 'error' : undefined}
            detail={a.devices ? `${a.devices} appareil${a.devices > 1 ? 's' : ''}` : 'Aucun appareil'}
            accessory="chevron"
            onClick={() => setOpenId(a.id)}
          />
        ))}
        <ListRow title={<span className="text-accent-text">Ajouter un utilisateur…</span>} icon={<UserPlus strokeWidth={1.75} />} onClick={() => setAdding(true)} />
      </Group>
      <NewUserSheet open={adding} onClose={() => setAdding(false)} />
      <AccountSheet account={open} onClose={() => setOpenId(null)} />
    </>
  )
}

function NewUserSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const qc = useQueryClient()
  const phone = useShell().device === 'phone'
  const first = useRef<HTMLInputElement>(null)
  const [username, setUsername] = useState('')
  const [email, setEmail] = useState('')
  // An address left unfinished is told once the field is left, not while it is typed
  const [emailLeft, setEmailLeft] = useState(false)
  const [password, setPassword] = useState('')
  // A ready-made duration, or « Autre » : the end day of your choice
  const [duration, setDuration] = useState<Duration | 'date'>('1y')
  const [day, setDay] = useState('')
  const [access, setAccess] = useState<AccountAccess>('all')
  const expiresAt = duration === 'date' ? endOfDay(day) : endOf(duration)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const formId = useId()

  const nameOk = /^[A-Za-z0-9_-]{3,50}$/.test(username.trim())
  // Optional: the name is enough to sign in
  const emailOk = !email.trim() || /^\S+@\S+\.\S+$/.test(email.trim())
  const valid = nameOk && emailOk && passwordOk(password) && (duration !== 'date' || !!expiresAt)

  function close() {
    if (saving) return
    onClose()
    setUsername(''); setEmail(''); setEmailLeft(false); setPassword(''); setDuration('1y'); setDay(''); setAccess('all'); setError(null)
  }

  async function submit() {
    if (!valid || saving) return
    setSaving(true); setError(null)
    try {
      await usersService.create({ username: username.trim(), email: email.trim() || null, password, expiresAt, access })
      await qc.invalidateQueries({ queryKey: ['accounts'] })
      toast.success(`Compte « ${username.trim()} » créé`)
      setSaving(false)
      close()
    } catch (err) {
      const status = isAxiosError(err) ? err.response?.status : undefined
      setError(status === 409 ? (email.trim() ? 'Ce nom ou cet e-mail est déjà utilisé.' : 'Ce nom est déjà utilisé.') : errorOf(err, 'Impossible de créer le compte.'))
      setSaving(false)
    }
  }

  const create = 'Créer'
  return (
    <Sheet
      open={open}
      onClose={close}
      title="Nouvel utilisateur"
      size="sm"
      dismissible={!saving}
      initialFocus={first}
      phoneHeader={{
        left: <Button variant="plain" onClick={close}>Annuler</Button>,
        right: <Button variant="plain" className="font-semibold" loading={saving} disabled={!valid} type="submit" form={formId}>{create}</Button>,
      }}
      footer={phone ? undefined : <><Button onClick={close}>Annuler</Button><Button variant="primary" loading={saving} disabled={!valid} type="submit" form={formId}>{create}</Button></>}
    >
      <form id={formId} className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); void submit() }}>
        <TextField ref={first} label="Nom d’utilisateur" value={username} onChange={(e) => { setUsername(e.target.value); setError(null) }}
          autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false} maxLength={50}
          hint="Sert à se connecter : lettres, chiffres, _ et -"
          error={username && !nameOk ? '3 à 50 caractères : lettres, chiffres, _ et - (sans espace ni accent).' : undefined} />
        <TextField label="E-mail (facultatif)" type="email" inputMode="email" value={email}
          onChange={(e) => { setEmail(e.target.value); setEmailLeft(false); setError(null) }} onBlur={() => setEmailLeft(true)}
          autoComplete="off" autoCapitalize="none" spellCheck={false}
          hint="Permet aussi de se connecter"
          error={emailLeft && !emailOk ? 'Adresse incomplète : corrige-la, ou laisse vide.' : undefined} />
        <ChosenPassword label="Mot de passe" value={password} onChange={(v) => { setPassword(v); setError(null) }} />
        <div className="flex flex-col gap-1.5">
          <span className="text-subhead text-label2">Accès</span>
          <SegmentedControl<AccountAccess> label="Accès" full value={access} onChange={setAccess} options={ACCESS_OPTIONS} />
          <p className="text-caption text-label2">{ACCESS_NOTE[access]}</p>
        </div>
        <div className="flex flex-col gap-1.5">
          <span className="text-subhead text-label2" id={`${formId}-d`}>Durée du compte</span>
          {/* The ready-made durations; « Choisir une date… » for any other (no segment selected then) */}
          <SegmentedControl<Duration | 'date'> label="Durée du compte" full value={duration} onChange={setDuration}
            options={DURATIONS.map((d) => ({ value: d.value, label: d.label }))} />
          {duration === 'date' ? (
            <TextField label="Dernier jour du compte" hideLabel type="date" min={firstEndDay()} value={day}
              onChange={(e) => { setDay(e.target.value); setError(null) }} aria-label="Dernier jour du compte"
              error={day && !expiresAt ? 'Choisis une date après aujourd’hui.' : undefined} />
          ) : (
            <Button size="small" variant="plain" className="self-start" onClick={() => setDuration('date')}>Choisir une date…</Button>
          )}
          <p className="text-caption text-label2">
            {duration === 'none' ? 'Le compte reste ouvert jusqu’à ce que tu le supprimes.'
              : expiresAt ? `Le compte se ferme le ${formatDay(expiresAt)} ; tu peux le prolonger.`
                : 'Choisis le dernier jour du compte.'}
          </p>
        </div>
        {error && <p role="alert" className="text-subhead text-danger-text">{error}</p>}
      </form>
    </Sheet>
  )
}

/** Runs an action of an account's sheet: « done » when it worked, else what went wrong. True when it worked. */
type Run = (action: () => Promise<unknown>, done: string) => Promise<boolean>

/** « Nouveau mot de passe… »: forgotten, another one is chosen here and given to the person. What is typed goes with the sheet. */
function NewPasswordGroup({ account: a, busy, run }: { account: Account; busy: boolean; run: Run }) {
  const [choosing, setChoosing] = useState(false)
  const [password, setPassword] = useState('')
  const close = () => { setChoosing(false); setPassword('') }

  async function save() {
    if (!passwordOk(password) || busy) return
    if (await run(() => usersService.setPassword(a.id, password), 'Nouveau mot de passe enregistré')) close()
  }

  return (
    <Group header="Mot de passe" footer={`En cas d’oubli, choisis-en un autre et donne-le à ${a.username}. Ses appareils seront déconnectés.${a.twoFactor ? ' Sa double authentification restera activée.' : ''}`}>
      {!choosing ? (
        <ListRow title={<span className="text-accent-text">Nouveau mot de passe…</span>} onClick={() => setChoosing(true)} disabled={busy} />
      ) : (
        <form role="listitem" className="nx-row relative flex flex-col gap-2 px-4 py-3" onSubmit={(e) => { e.preventDefault(); void save() }}>
          {/* Whose it is, for a password manager: never kept as the admin's own */}
          <input type="text" autoComplete="username" value={a.username} readOnly hidden />
          <ChosenPassword label="Nouveau mot de passe" hideLabel value={password} onChange={setPassword} autoFocus />
          <div className="flex justify-end gap-2">
            <Button size="small" variant="plain" onClick={close} disabled={busy}>Annuler</Button>
            <Button size="small" variant="primary" type="submit" disabled={busy || !passwordOk(password)}>Enregistrer</Button>
          </div>
        </form>
      )}
    </Group>
  )
}

function AccountSheet({ account, onClose }: { account: Account | null; onClose: () => void }) {
  const qc = useQueryClient()
  const confirm = useConfirm()
  const me = useAuthStore((s) => s.user?.id)
  const [busy, setBusy] = useState(false)
  // « Choisir une date… » : the end day of your choice
  const [picking, setPicking] = useState(false)
  const [day, setDay] = useState('')
  const menu = useContextMenu()
  const { data: sessions } = useQuery({ queryKey: ['sessions'], queryFn: usersService.sessions, enabled: !!account })
  const { data: journal } = useQuery({
    queryKey: ['logins', account?.id], queryFn: () => usersService.logins({ user: account!.id, limit: 10 }), enabled: !!account,
  })
  // Keeps the last account on screen while the sheet closes
  const [shown, setShown] = useState<Account | null>(account)
  if (account && account !== shown) setShown(account)
  const a = account ?? shown
  if (!a) return <Sheet open={false} onClose={onClose} />
  const devices = (sessions ?? []).filter((s) => s.userId === a.id)
  const isUser = a.role === 'user'

  const refresh = () => Promise.all([
    qc.invalidateQueries({ queryKey: ['accounts'] }), qc.invalidateQueries({ queryKey: ['sessions'] }),
    qc.invalidateQueries({ queryKey: ['logins'] }),
  ])

  const run: Run = async (action, done) => {
    setBusy(true)
    try { await action(); await refresh(); toast.success(done); return true }
    catch (err) { toast.error(errorOf(err, 'L’action n’a pas abouti.')); return false }
    finally { setBusy(false) }
  }

  const saved = (end: string | null) => (end ? `Compte ouvert jusqu’au ${formatDay(end)}` : 'Compte sans limite de durée')

  /** What the account opens, at once (its pages follow at its next request). */
  async function changeAccess(access: AccountAccess) {
    if (access === a!.access || busy) return
    await run(() => usersService.setAccess(a!.id, access), `Accès : ${ACCESS_LABEL[access]}`)
  }

  /** Corrects the limit: no limit, or the chosen duration from today. */
  async function setDuration(duration: Duration) {
    const end = endOf(duration)
    await run(() => usersService.setExpiry(a!.id, end), saved(end))
  }

  /** « Prolonger » : adds the duration to the current end. */
  async function extend(duration: Duration) {
    const end = endOf(duration, a!.expiresAt ? new Date(a!.expiresAt) : new Date())
    await run(() => usersService.setExpiry(a!.id, end), saved(end))
  }

  async function setDayEnd() {
    const end = endOfDay(day)
    if (!end) return
    await run(() => usersService.setExpiry(a!.id, end), `Compte ouvert jusqu’au ${formatDay(end)}`)
    setPicking(false); setDay('')
  }

  async function clearJournal() {
    const ok = await confirm({
      title: `Effacer les connexions de ${a!.username} ?`,
      message: 'Ses lignes du journal des connexions sont supprimées. Ses appareils restent connectés.',
      confirmLabel: 'Effacer', danger: true,
    })
    if (ok) await run(() => usersService.clearLogins(a!.id), 'Connexions effacées')
  }

  async function signOutEverywhere() {
    const ok = await confirm({
      title: `Déconnecter tous les appareils de ${a!.username} ?`,
      message: 'Chaque appareil devra se reconnecter avec le mot de passe.',
      confirmLabel: 'Déconnecter', danger: true,
    })
    if (ok) await run(() => usersService.signOutEverywhere(a!.id), 'Tous les appareils ont été déconnectés')
  }

  async function resetTwoFactor() {
    const ok = await confirm({
      title: `Désactiver la double authentification de ${a!.username} ?`,
      message: 'À faire si son téléphone est perdu : son mot de passe suffira pour se connecter, jusqu’à ce que la double authentification soit réactivée dans ses réglages.',
      confirmLabel: 'Désactiver', danger: true,
    })
    if (ok) await run(() => usersService.resetTwoFactor(a!.id), 'Double authentification désactivée')
  }

  async function remove() {
    const ok = await confirm({
      title: `Supprimer le compte « ${a!.username} » ?`,
      message: 'Ses appareils sont déconnectés, sa liste et son historique de lecture sont effacés. Les fichiers de la bibliothèque ne sont pas touchés.',
      confirmLabel: 'Supprimer', danger: true,
    })
    if (!ok) return
    setBusy(true)
    try {
      await usersService.remove(a!.id)
      onClose()
      await refresh()
      toast.success(`Compte « ${a!.username} » supprimé`)
    } catch (err) { toast.error(errorOf(err, 'Impossible de supprimer ce compte.')) }
    finally { setBusy(false) }
  }

  return (
    <Sheet open={!!account} onClose={onClose} title={a.username} size="md" dismissible={!busy}
      phoneHeader={{ right: <Button variant="plain" className="font-semibold" onClick={onClose}>OK</Button> }}
      footer={<Button variant="primary" onClick={onClose} className="max-md:hidden">OK</Button>}>
      <div className="flex flex-col gap-6">
        <Group>
          {a.email && <ListRow title="E-mail" detail={a.email} />}
          <ListRow title="Type de compte" detail={roleLabel(a)} />
          {!isUser && <ListRow title="Accès" detail="Tout" />}
          <ListRow title="Créé le" detail={formatDay(a.createdAt)} />
          <ListRow title="Dernière connexion" detail={a.lastLogin ? formatWhen(a.lastLogin) : 'Jamais'} />
          <ListRow title="Double authentification" detail={a.twoFactor ? 'Activée' : 'Désactivée'} />
          {isUser && <ListRow title={a.expired ? 'Expiré le' : 'Fin du compte'} detail={a.expiresAt ? formatDay(a.expiresAt) : 'Sans limite'} status={a.expired ? 'error' : undefined} />}
        </Group>

        {isUser && <NewPasswordGroup key={a.id} account={a} busy={busy} run={run} />}

        {isUser && (
          <Group header="Accès" footer={ACCESS_NOTE[a.access]}>
            <div role="listitem" className="nx-row relative px-4 py-3">
              <SegmentedControl<AccountAccess> label="Accès" full value={a.access} onChange={(v) => void changeAccess(v)} options={ACCESS_OPTIONS} />
            </div>
          </Group>
        )}

        {isUser && (
          <Group
            header="Durée du compte"
            footer={a.expiresAt && !a.expired
              ? 'Une durée compte à partir d’aujourd’hui ; « Prolonger » l’ajoute à la date de fin actuelle.'
              : 'Une durée compte à partir d’aujourd’hui.'}
          >
            {/* Correct the limit at once: « Illimité » is selected for an account without one */}
            <div role="listitem" className="nx-row relative px-4 py-3">
              <SegmentedControl<Duration | 'date'> label="Durée du compte" full value={a.expiresAt ? 'date' : 'none'}
                onChange={(v) => { if (v !== 'date' && !busy) void setDuration(v) }}
                options={DURATIONS.map((d) => ({ value: d.value, label: d.label }))} />
            </div>
            {a.expiresAt && !a.expired && (
              // The buttons go under « Prolonger » when the row is too narrow (iPhone)
              <div role="listitem" className="nx-row relative flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-2.5 min-h-row">
                <span className="text-label mr-auto">Prolonger</span>
                <span className="flex gap-1.5">
                  {DURATIONS.filter((d) => d.value !== 'none').map((d) => (
                    <Button key={d.value} size="small" disabled={busy} onClick={() => void extend(d.value)}>+ {d.label}</Button>
                  ))}
                </span>
              </div>
            )}
            {!picking && <ListRow title={<span className="text-accent-text">Choisir une date…</span>} onClick={() => setPicking(true)} disabled={busy} />}
            {picking && (
              <form role="listitem" className="nx-row relative flex flex-col gap-2 px-4 py-3"
                onSubmit={(e) => { e.preventDefault(); void setDayEnd() }}>
                <TextField label="Dernier jour du compte" hideLabel type="date" min={firstEndDay()} value={day}
                  onChange={(e) => setDay(e.target.value)} aria-label="Dernier jour du compte" />
                <div className="flex justify-end gap-2">
                  <Button size="small" variant="plain" onClick={() => { setPicking(false); setDay('') }}>Annuler</Button>
                  <Button size="small" variant="primary" type="submit" disabled={busy || !endOfDay(day)}>Enregistrer</Button>
                </div>
              </form>
            )}
          </Group>
        )}

        <Group header="Appareils connectés">
          {!sessions ? <SkeletonRows rows={1} /> : devices.length === 0
            ? <ListRow title={<span className="text-label2">Aucun appareil connecté</span>} />
            : devices.map((s) => <DeviceRow key={s.id} s={s} withName={false} />)}
        </Group>

        <Group header="Dernières connexions">
          {!journal ? <SkeletonRows rows={2} /> : journal.length === 0
            ? <ListRow title={<span className="text-label2">Aucune connexion</span>} />
            : journal.map((e) => <SignInRow key={e.id} e={e} withName={false} menu={menu} />)}
        </Group>

        <Group>
          {devices.length > 0 && a.id !== me && <ListRow title="Déconnecter tous les appareils" destructive onClick={() => void signOutEverywhere()} disabled={busy} />}
          {(journal?.length ?? 0) > 0 && <ListRow title="Effacer ses connexions du journal…" destructive onClick={() => void clearJournal()} disabled={busy} />}
          {isUser && a.twoFactor && <ListRow title="Désactiver sa double authentification…" destructive onClick={() => void resetTwoFactor()} disabled={busy} />}
          {isUser && <ListRow title="Supprimer le compte…" destructive onClick={() => void remove()} disabled={busy} />}
          {!isUser && <ListRow wrap title={<span className="text-label2">Un compte administrateur se supprime dans le terminal : <code className="font-mono">bash scripts/delete-account.sh {a.username}</code></span>} />}
        </Group>
      </div>
      {menu.element}
    </Sheet>
  )
}

/* ── Appareils connectés ─────────────────────────────────────────────────── */

function DeviceRow({ s, withName = true }: { s: DeviceSession; withName?: boolean }) {
  const qc = useQueryClient()
  const confirm = useConfirm()
  const [busy, setBusy] = useState(false)
  const Icon = deviceIcon(s)

  async function revoke() {
    const ok = await confirm({
      title: `Déconnecter ${withName ? `${s.username} sur ` : ''}${s.device} ?`,
      message: s.tv ? 'Cette télévision affichera de nouveau un code.' : 'Cet appareil devra se reconnecter avec le mot de passe. Ses notifications s’arrêtent.',
      confirmLabel: 'Déconnecter', danger: true,
    })
    if (!ok) return
    setBusy(true)
    try {
      await usersService.revokeSession(s.id)
      await Promise.all([qc.invalidateQueries({ queryKey: ['sessions'] }), qc.invalidateQueries({ queryKey: ['accounts'] })])
      toast.success('Appareil déconnecté')
    } catch (err) { toast.error(errorOf(err, 'Impossible de déconnecter cet appareil.')) }
    finally { setBusy(false) }
  }

  return (
    <ListRow
      icon={<Icon strokeWidth={1.75} />}
      iconTone="gray"
      // The device on the first line (fits beside the button), who and where below (wraps)
      title={s.device}
      subtitle={[withName ? s.username : null, placeOf(s), s.current ? null : formatWhen(s.lastActiveAt)].filter(Boolean).join(' · ')}
      wrap
      aria-label={`${withName ? `${s.username}, ` : ''}${s.device}, ${placeOf(s)}`}
    >
      {s.current
        ? <span className="text-subhead text-label2 shrink-0">Cet appareil</span>
        : <Button size="small" variant="destructive" loading={busy} onClick={() => void revoke()} aria-label={`Déconnecter ${s.device}`}>Déconnecter</Button>}
    </ListRow>
  )
}

export function DevicesGroup() {
  const { data: sessions, isError } = useQuery({ queryKey: ['sessions'], queryFn: usersService.sessions, refetchInterval: 60_000 })
  return (
    <Group
      id="appareils"
      header="Appareils connectés"
      footer="Le lieu est approximatif : Cloudflare le déduit de l’adresse IP (avec un VPN, c’est celui du VPN). Un nouvel appareil t’envoie une notification."
    >
      {isError ? (
        <EmptyState className="py-8" title="Appareils indisponibles" message="Le serveur n’a pas répondu. Réessaie dans un instant." />
      ) : !sessions ? <SkeletonRows rows={2} /> : sessions.length === 0
        ? <ListRow title={<span className="text-label2">Aucun appareil connecté</span>} />
        : sessions.map((s) => <DeviceRow key={s.id} s={s} />)}
    </Group>
  )
}

/* ── Journal des connexions ──────────────────────────────────────────────── */

/** Removes one entry of the journal (and refreshes the lists showing it). */
function useDeleteLogin() {
  const qc = useQueryClient()
  return async (id: string) => {
    try {
      await usersService.deleteLogin(id)
      await qc.invalidateQueries({ queryKey: ['logins'] })
    } catch (err) { toast.error(errorOf(err, 'Impossible de supprimer cette entrée.')) }
  }
}

type Menu = ReturnType<typeof useContextMenu>

/**
 * One sign-in. Right click / long press: « Supprimer du journal »; with `trash`, a delete
 * button on the row too (the full journal).
 */
function SignInRow({ e, withName = true, menu, trash }: { e: SignInEvent; withName?: boolean; menu: Menu; trash?: boolean }) {
  const remove = useDeleteLogin()
  // What happened first on the second line (wraps): « Mot de passe incorrect · Lyon, France · hier à 21:04 »
  const what = e.success ? (e.newDevice ? 'Nouvel appareil' : null) : SIGN_IN_REASON[e.reason]
  return (
    <div className="contents" {...menu.bind([{ label: 'Supprimer du journal', icon: <Trash2 size={16} strokeWidth={1.75} />, destructive: true, onSelect: () => void remove(e.id) }])}>
    <ListRow
      icon={e.success ? <CheckCircle2 strokeWidth={1.75} /> : <XCircle strokeWidth={1.75} />}
      iconTone={e.success ? 'green' : 'red'}
      title={withName ? `${e.username} · ${e.device}` : e.device}
      subtitle={<>{what && <span className={e.success ? 'text-accent-text' : 'text-danger-text'}>{what} · </span>}{placeOf(e)} · {formatWhen(e.at)}</>}
      wrap
      aria-label={`${withName ? `${e.username}, ` : ''}${e.device}, ${what ?? 'connecté'}, ${placeOf(e)}, ${formatWhen(e.at)}`}
    >
      {trash && (
        <button type="button" onClick={() => void remove(e.id)} aria-label="Supprimer cette entrée du journal"
          className="shrink-0 -mr-2 w-11 h-11 grid place-items-center rounded-full text-danger-text active:opacity-50">
          <Trash2 size={18} strokeWidth={1.75} />
        </button>
      )}
    </ListRow>
    </div>
  )
}

export function SignInsGroup() {
  const phone = useShell().device === 'phone'
  const qc = useQueryClient()
  const confirm = useConfirm()
  const menu = useContextMenu()
  const [all, setAll] = useState(false)
  const { data: events, isError } = useQuery({ queryKey: ['logins', 'all'], queryFn: () => usersService.logins({ limit: 100 }), refetchInterval: 60_000 })
  const shown = events?.slice(0, 8)

  async function clearAll() {
    const ok = await confirm({
      title: 'Effacer tout le journal des connexions ?',
      message: 'Toutes les connexions enregistrées sont supprimées. Les appareils restent connectés.',
      confirmLabel: 'Tout effacer', danger: true,
    })
    if (!ok) return
    try {
      await usersService.clearLogins()
      await qc.invalidateQueries({ queryKey: ['logins'] })
      setAll(false)
      toast.success('Journal effacé')
    } catch (err) { toast.error(errorOf(err, 'Impossible d’effacer le journal.')) }
  }

  return (
    <>
      <Group
        id="journal"
        header="Journal des connexions"
        footer="Chaque connexion à Nexus, réussie ou refusée, gardée 6 mois. Clic droit ou appui long sur une ligne pour la supprimer."
        action={events?.length ? <button type="button" className="text-subhead text-accent-text hover:underline" onClick={() => setAll(true)}>{events.length > 8 ? 'Tout afficher' : 'Modifier'}</button> : undefined}
      >
        {isError ? (
          <EmptyState className="py-8" title="Journal indisponible" message="Le serveur n’a pas répondu. Réessaie dans un instant." />
        ) : !shown ? <SkeletonRows rows={3} /> : shown.length === 0
          ? <ListRow title={<span className="text-label2">Aucune connexion pour l’instant</span>} />
          : shown.map((e) => <SignInRow key={e.id} e={e} menu={menu} />)}
      </Group>
      <Sheet open={all} onClose={() => setAll(false)} title={phone ? 'Connexions' : 'Journal des connexions'} size="md"
        phoneHeader={{
          left: <Button variant="destructive-plain" onClick={() => void clearAll()} disabled={!events?.length}>Tout effacer</Button>,
          right: <Button variant="plain" className="font-semibold" onClick={() => setAll(false)}>OK</Button>,
        }}
        footer={<>
          <Button variant="destructive" onClick={() => void clearAll()} disabled={!events?.length} className="max-md:hidden mr-auto">Tout effacer…</Button>
          <Button variant="primary" onClick={() => setAll(false)} className="max-md:hidden">OK</Button>
        </>}>
        {events?.length
          ? <Group>{events.map((e) => <SignInRow key={e.id} e={e} menu={menu} trash />)}</Group>
          : <EmptyState className="py-10" title="Journal vide" message="Les prochaines connexions s’afficheront ici." />}
        {menu.element}
      </Sheet>
      {!all && menu.element}
    </>
  )
}
