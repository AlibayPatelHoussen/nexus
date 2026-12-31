import { lazy, Suspense, useId, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import toast from 'react-hot-toast'
import { isAxiosError } from 'axios'
import { twoFactorService } from '@/services/twoFactorService'
import { useShell } from '@/components/shell/shellContext'
import { Group, ListRow } from '@/components/ui/GroupedList'
import Sheet from '@/components/ui/Sheet'
import Button from '@/components/ui/Button'
import TextField from '@/components/ui/TextField'
import PasswordField from '@/components/ui/PasswordField'
import CopyButton from '@/components/ui/CopyButton'
import Skeleton, { SkeletonRows } from '@/components/ui/Skeleton'
import EmptyState from '@/components/ui/EmptyState'
import { serverError } from '@/utils/errorToast'
import { saveText } from '@/utils/saveFile'
import { formatDay } from '@/utils'

// Only this sheet draws a QR code
const QrCode = lazy(() => import('@/components/ui/QrCode'))

type Mode = 'enable' | 'codes' | 'disable'
const KEY = ['two-factor']

/**
 * Réglages › Double authentification, for the account signed in: a code from an authenticator app
 * after the password. Switched on with the password then a first code (the other devices are signed
 * out), off with the password and a code; recovery codes for the day the phone is lost.
 */
export default function TwoFactorGroup() {
  const { data, isError } = useQuery({ queryKey: KEY, queryFn: twoFactorService.state })
  // `n`: a sheet of its own each time, nothing left of the last one
  const [sheet, setSheet] = useState<{ mode: Mode; open: boolean; n: number }>({ mode: 'enable', open: false, n: 0 })
  const show = (mode: Mode) => setSheet((s) => ({ mode, open: true, n: s.n + 1 }))
  const left = data?.recoveryCodes ?? 0

  return (
    <>
      <Group
        id="double-authentification"
        header="Double authentification"
        footer={data?.enabled
          ? 'À chaque connexion, un code de ton app d’authentification est demandé après le mot de passe.'
          : 'Un code donné par ton téléphone, en plus du mot de passe : le mot de passe seul n’ouvre plus Nexus.'}
      >
        {isError ? (
          <EmptyState className="py-8" title="Réglage indisponible" message="Le serveur n’a pas répondu. Réessaie dans un instant." />
        ) : !data ? <SkeletonRows rows={1} /> : !data.enabled ? (
          <ListRow title="Désactivée"><Button size="small" onClick={() => show('enable')}>Activer…</Button></ListRow>
        ) : <>
          <ListRow title="Activée" status="ok" subtitle={data.since ? `Depuis le ${formatDay(data.since)}` : undefined} />
          <ListRow title="Codes de secours" status={left < 3 ? 'warn' : undefined} detail={left ? `${left} restant${left > 1 ? 's' : ''}` : 'Aucun'}
            accessory="chevron" onClick={() => show('codes')} />
          <ListRow title="Désactiver…" destructive onClick={() => show('disable')} />
        </>}
      </Group>
      <TwoFactorSheet key={sheet.n} mode={sheet.mode} open={sheet.open} onClose={() => setSheet((s) => ({ ...s, open: false }))} />
    </>
  )
}

const TITLE: Record<Mode, string> = { enable: 'Double authentification', codes: 'Codes de secours', disable: 'Désactiver la double authentification' }

/** Password → the app and its first code → recovery codes; or password and code (new codes, off). */
function TwoFactorSheet({ mode, open, onClose }: { mode: Mode; open: boolean; onClose: () => void }) {
  const qc = useQueryClient()
  const phone = useShell().device === 'phone'
  const [password, setPassword] = useState('')
  const [code, setCode] = useState('')
  const [app, setApp] = useState<{ key: string; uri: string } | null>(null)
  const [codes, setCodes] = useState<string[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<{ on: 'password' | 'code' | 'form'; text: string } | null>(null)
  const formId = useId()
  const passwordRef = useRef<HTMLInputElement>(null)
  const codeRef = useRef<HTMLInputElement>(null)

  const askPassword = !codes && !app
  const askCode = !codes && (mode !== 'enable' || !!app)
  const ready = (!askPassword || !!password) && (!askCode || code.trim().length >= 6)

  async function submit() {
    if (codes) { onClose(); return }
    if (!ready || busy) return
    setBusy(true); setError(null)
    try {
      if (mode === 'disable') {
        await twoFactorService.disable(password, code)
        toast.success('Double authentification désactivée')
        onClose()
      } else if (mode === 'codes') setCodes(await twoFactorService.renewCodes(password, code))
      else if (!app) setApp(await twoFactorService.setUp(password))
      else setCodes(await twoFactorService.enable(code))
      if (mode !== 'enable' || app) await qc.invalidateQueries({ queryKey: KEY })
    } catch (err) {
      const why = isAxiosError(err) ? (err.response?.data as { code?: string } | undefined)?.code : undefined
      if (why === 'WRONG_PASSWORD') {
        setError({ on: 'password', text: 'Le mot de passe est incorrect.' })
        passwordRef.current?.focus()
      } else if (why === 'WRONG_CODE' || why === 'CODE_USED') {
        setError({ on: 'code', text: serverError(err) })
        setCode('')
        codeRef.current?.focus()
      } else setError({ on: 'form', text: serverError(err) })
    } finally { setBusy(false) }
  }

  const next = codes ? 'Terminé' : mode === 'disable' ? 'Désactiver' : mode === 'codes' ? 'Créer' : app ? 'Activer' : 'Suivant'
  const submitButton = { type: 'submit', form: formId, loading: busy, disabled: !ready } as const
  const errorOn = (field: 'password' | 'code') => (error?.on === field ? error.text : undefined)

  return (
    <Sheet
      open={open}
      onClose={onClose}
      // (on a phone, « Désactiver » is already beside it)
      title={phone && mode === 'disable' ? 'Confirmation' : TITLE[mode]}
      size="sm"
      // The recovery codes are shown once: only « Terminé » leaves them
      dismissible={!busy && !codes}
      phoneHeader={{
        left: codes ? undefined : <Button variant="plain" onClick={onClose} disabled={busy}>Annuler</Button>,
        right: <Button variant={mode === 'disable' ? 'destructive-plain' : 'plain'} className="font-semibold" {...submitButton}>{next}</Button>,
      }}
      footer={phone ? undefined : <>
        {!codes && <Button onClick={onClose} disabled={busy}>Annuler</Button>}
        <Button variant={mode === 'disable' ? 'destructive' : 'primary'} {...submitButton}>{next}</Button>
      </>}
    >
      <form id={formId} className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); void submit() }}>
        {codes ? <RecoveryCodes codes={codes} /> : <>
          <p className="text-callout text-label2">
            {mode === 'disable' ? 'Le mot de passe suffira de nouveau pour se connecter.'
              : mode === 'codes' ? 'Huit nouveaux codes remplacent les précédents, qui ne serviront plus.'
                : !app ? 'À chaque connexion, Nexus demandera après ton mot de passe un code à 6 chiffres, donné par une app de ton téléphone : Mots de passe (iPhone), Google Authenticator, 1Password…'
                  : phone ? 'Ajoute Nexus à ton app d’authentification, puis saisis le code qu’elle affiche.'
                    : 'Scanne ce code avec ton app d’authentification, puis saisis le code à 6 chiffres qu’elle affiche.'}
          </p>
          {app && <AppKey app={app} phone={phone} />}
          {askPassword && (
            <PasswordField ref={passwordRef} label="Ton mot de passe" autoComplete="current-password" value={password} autoFocus data-autofocus
              onChange={(e) => { setPassword(e.target.value); setError(null) }} error={errorOn('password')} />
          )}
          {askCode && (
            <TextField ref={codeRef} label={mode === 'enable' ? 'Code affiché par l’app' : 'Code de l’app, ou un code de secours'} value={code}
              inputMode={mode === 'enable' ? 'numeric' : 'text'} autoComplete="one-time-code" autoCapitalize="none" autoCorrect="off" spellCheck={false}
              maxLength={40} autoFocus={mode === 'enable' && !phone}
              onChange={(e) => { setCode(e.target.value); setError(null) }} error={errorOn('code')}
              hint={mode === 'enable' ? 'Tes autres appareils seront déconnectés.' : undefined} />
          )}
          {error?.on === 'form' && <p role="alert" className="text-subhead text-danger-text">{error.text}</p>}
        </>}
      </form>
    </Sheet>
  )
}

/** The key for the app: to scan (another device), to open here (this phone), to copy. */
function AppKey({ app, phone }: { app: { key: string; uri: string }; phone: boolean }) {
  const openApp = () => { window.location.href = app.uri }
  return (
    <div className="flex flex-col items-center gap-3">
      {phone ? <Button variant="primary" size="large" onClick={openApp}>Ouvrir mon app d’authentification</Button> : <>
        <Suspense fallback={<Skeleton className="w-[190px] h-[190px] rounded-card" />}>
          <QrCode text={app.uri} label="QR code à scanner avec l’app d’authentification" className="w-[190px] h-[190px]" />
        </Suspense>
        <Button variant="plain" onClick={openApp}>Ouvrir l’app de cet appareil</Button>
      </>}
      <div className="w-full flex items-center gap-3 rounded-control bg-fill2 px-3 py-2">
        <div className="flex-1 min-w-0">
          <p className="text-caption text-label2">Ou saisis cette clé dans l’app</p>
          <p className="text-subhead text-label font-mono wrap-break-word">{app.key.match(/.{1,4}/g)?.join(' ')}</p>
        </div>
        <CopyButton command={app.key} />
      </div>
    </div>
  )
}

function RecoveryCodes({ codes }: { codes: string[] }) {
  const text = codes.join('\n')
  return (
    <>
      <p className="text-callout text-label2">
        Téléphone perdu ? Un de ces codes remplace celui de l’app, une seule fois. Garde-les ailleurs que sur ton téléphone : ils ne seront plus affichés.
      </p>
      <ul className="grid md:grid-cols-2 gap-x-4 gap-y-2 rounded-group bg-fill2 px-4 py-3" aria-label="Codes de secours">
        {codes.map((c) => <li key={c} className="text-subhead text-label font-mono text-center whitespace-nowrap">{c}</li>)}
      </ul>
      <div className="flex justify-center gap-2">
        <CopyButton command={text} />
        <Button size="small" onClick={() => saveText('nexus-codes-de-secours.txt', `Codes de secours de Nexus (${window.location.hostname})\nChacun ne sert qu’une fois.\n\n${text}\n`)}>Enregistrer…</Button>
      </div>
    </>
  )
}
