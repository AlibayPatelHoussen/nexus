import { useEffect, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { Eye, EyeOff } from 'lucide-react'
import { useAuthStore } from '@/stores/authStore'
import { authService } from '@/services/authService'
import { takeSignOutReason } from '@/services/api'
import { resyncPush } from '@/services/pushService'
import { isIptvHost, rememberedIptvUrl } from '@/components/shell/access'
import { getServerHealth } from '@/services/versionService'
import Button from '@/components/ui/Button'

const SIGNED_OUT = {
  expired: 'Ce compte a expiré. Demande à l’administrateur de le prolonger.',
  ended: 'Tu as été déconnecté de cet appareil. Reconnecte-toi.',
}

/** Sign-in, in the spirit of the Apple ID screen: centred, quiet, one clear action. */
export default function LoginPage() {
  const navigate = useNavigate()
  // The page that asked for a session (a television's QR code), opened once signed in
  const next = (useLocation().state as { next?: string } | null)?.next
  const setAuth  = useAuthStore((s) => s.setAuth)
  const setTheme = useAuthStore((s) => s.setTheme)

  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [showPass, setShowPass] = useState(false)
  const [loading,  setLoading]  = useState(false)
  // Why this device was signed out (account expired, session ended elsewhere), said once
  const [error,    setError]    = useState<string | null>(() => {
    const reason = takeSignOutReason()
    return reason ? SIGNED_OUT[reason] : null
  })
  // The IPTV's own address: its sign-in (an « IPTV seulement » account sent here from Nexus is told why).
  // Known on this device, else asked to the server (a subdomain opened for the first time)
  const [iptvUrl, setIptvUrl] = useState(rememberedIptvUrl)
  useEffect(() => {
    getServerHealth().then((h) => setIptvUrl(h.iptvUrl ?? null)).catch(() => { /* offline: the remembered one */ })
  }, [])
  const iptv = isIptvHost(iptvUrl)
  const fromNexus = iptv && new URLSearchParams(window.location.search).get('from') === 'nexus'
  const passRef = useRef<HTMLInputElement>(null)
  // Double authentication: the password is right, a code of the app (or a recovery code) is asked too
  const [codeAsked, setCodeAsked] = useState(false)
  const [recovery, setRecovery] = useState(false)
  const [code, setCode] = useState('')
  const codeRef = useRef<HTMLInputElement>(null)

  function backToPassword() {
    setCodeAsked(false); setRecovery(false); setCode('')
  }

  async function signIn(typed?: string) {
    if (!username || !password || loading) return
    setLoading(true)
    setError(null)
    try {
      const result = await authService.login(username, password, typed)
      if ('codeRequired' in result) { setCodeAsked(true); return }
      localStorage.setItem('nexus_refresh_token', result.refreshToken)
      setAuth(result.user, result.accessToken)
      setTheme(result.user.theme)
      // Notifications already allowed on this device: they now belong to this account
      void resyncPush().catch(() => {})
      // Home by access: Aperçu with the media, else the IPTV
      navigate(next ?? '/', { replace: true })
    } catch (err: unknown) {
      const { status, data } = (err as { response?: { status?: number; data?: { error?: string; code?: string } } }).response ?? {}
      const said = data?.error || 'Le serveur ne répond pas. Vérifie qu’il est démarré, puis réessaie.'
      const wrongCode = data?.code === 'WRONG_CODE' || data?.code === 'CODE_USED'
      if (typed && (wrongCode || (status !== 401 && data?.code !== 'ACCOUNT_EXPIRED'))) {
        // The code only: name and password stay
        setError(said)
        if (wrongCode) setCode('')
        codeRef.current?.focus()
        return
      }
      setError(data?.code === 'ACCOUNT_EXPIRED' ? SIGNED_OUT.expired : status === 401 ? 'Identifiant ou mot de passe incorrect.' : said)
      backToPassword()
      setPassword('')
      passRef.current?.focus()
    } finally {
      setLoading(false)
    }
  }

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    if (!codeAsked) void signIn()
    else if (code.trim()) void signIn(code.trim())
  }

  /** The app's six digits are sent as soon as they are there (typed, or filled in by the phone) */
  function typeCode(value: string) {
    setError(null)
    if (recovery) { setCode(value); return }
    const digits = value.replace(/\D/g, '').slice(0, 6)
    setCode(digits)
    if (digits.length === 6) void signIn(digits)
  }

  const field = 'w-full bg-transparent outline-hidden text-label placeholder:text-label3 px-4 min-h-[44px] text-[17px] md:text-[15px]'
  const box = 'bg-surface rounded-[12px] overflow-hidden focus-within:shadow-[0_0_0_3px_color-mix(in_srgb,var(--accent)_35%,transparent)] transition-shadow duration-fast'
  const boxError = { boxShadow: error ? '0 0 0 1px var(--red)' : undefined }

  return (
    <main className="min-h-dvh grid place-items-center bg-bg px-4 safe-x" style={{ paddingTop: 'env(safe-area-inset-top, 0px)', paddingBottom: 'env(safe-area-inset-bottom, 0px)' }}>
      <div className="w-full max-w-[340px] flex flex-col items-center" style={{ animation: 'nx-fade-in 250ms var(--ease-out) both' }}>
        <img src="/icons/icon-192.png" alt="" width={72} height={72} className="rounded-[16px] mb-5" />
        <h1 className="text-[26px] font-semibold tracking-[-0.02em] text-label text-center">
          {codeAsked ? 'Double authentification' : iptv ? 'Se connecter à l’IPTV' : 'Se connecter à Nexus'}
        </h1>
        {fromNexus && !codeAsked && <p className="text-subhead text-label2 text-center mt-2">Ton compte s’ouvre ici, à l’adresse de l’IPTV.</p>}
        {next?.startsWith('/tv') && !codeAsked && <p className="text-subhead text-label2 text-center mt-2">Une fois connecté, tu pourras relier ta télévision.</p>}
        <p className="text-subhead text-label2 text-center text-balance mt-1 mb-7" id="login-help">
          {!codeAsked ? window.location.hostname
            : recovery ? 'Saisis un des codes de secours donnés à l’activation. Il ne sert qu’une fois.'
              : 'Saisis le code à 6 chiffres que ton app d’authentification affiche pour Nexus.'}
        </p>

        <form onSubmit={handleSubmit} className="w-full flex flex-col gap-4" noValidate>
          {!codeAsked ? (
            <div className={box} style={boxError}>
              <label className="sr-only" htmlFor="login-username">Identifiant</label>
              <input
                id="login-username"
                className={field}
                type="text"
                placeholder="Identifiant ou e-mail"
                value={username}
                onChange={(e) => { setUsername(e.target.value); setError(null) }}
                autoComplete="username"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                autoFocus
                required
              />
              <div className="relative hairline-t">
                <label className="sr-only" htmlFor="login-password">Mot de passe</label>
                <input
                  ref={passRef}
                  id="login-password"
                  className={`${field} pr-12`}
                  type={showPass ? 'text' : 'password'}
                  placeholder="Mot de passe"
                  value={password}
                  onChange={(e) => { setPassword(e.target.value); setError(null) }}
                  autoComplete="current-password"
                  required
                  aria-invalid={!!error || undefined}
                  aria-describedby={error ? 'login-error' : undefined}
                />
                <button
                  type="button"
                  className="absolute right-1 top-1/2 -translate-y-1/2 w-10 h-10 grid place-items-center rounded-full text-label2 hoverable"
                  onClick={() => setShowPass((s) => !s)}
                  aria-label={showPass ? 'Masquer le mot de passe' : 'Afficher le mot de passe'}
                  aria-pressed={showPass}
                >
                  {showPass ? <EyeOff size={18} strokeWidth={1.5} /> : <Eye size={18} strokeWidth={1.5} />}
                </button>
              </div>
            </div>
          ) : (
            <div className={box} style={boxError}>
              <label className="sr-only" htmlFor="login-code">{recovery ? 'Code de secours' : 'Code à 6 chiffres'}</label>
              {/* Another kind of code: another field (its keyboard changes on a phone) */}
              <input
                key={recovery ? 'recovery' : 'app'}
                ref={codeRef}
                id="login-code"
                className={recovery ? `${field} text-center font-mono` : `${field} text-center tabular font-semibold tracking-[0.3em] indent-[0.3em] min-h-[56px] text-[26px] md:text-[26px]`}
                type="text"
                placeholder={recovery ? 'xxxx-xxxx-xxxx-xxxx' : '000000'}
                value={code}
                onChange={(e) => typeCode(e.target.value)}
                inputMode={recovery ? 'text' : 'numeric'}
                autoComplete={recovery ? 'off' : 'one-time-code'}
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                readOnly={loading}
                autoFocus
                aria-invalid={!!error || undefined}
                aria-describedby={error ? 'login-error' : 'login-help'}
              />
            </div>
          )}

          {error && <p id="login-error" role="alert" className="text-subhead text-danger-text text-center -mt-1">{error}</p>}

          <Button type="submit" variant="primary" size="large" loading={loading} className="md:min-h-[40px] md:text-[15px]"
            disabled={codeAsked ? (recovery ? !code.trim() : code.length < 6) : !username || !password}>
            {loading ? 'Connexion…' : 'Se connecter'}
          </Button>
          {codeAsked && (
            <div className="flex flex-col items-center gap-1">
              <Button variant="plain" disabled={loading} onClick={() => { setRecovery(!recovery); setCode(''); setError(null) }}>
                {recovery ? 'Utiliser le code de l’app' : 'Utiliser un code de secours'}
              </Button>
              <Button variant="plain" disabled={loading} onClick={() => { backToPassword(); setError(null) }}>Retour</Button>
            </div>
          )}
        </form>
      </div>
    </main>
  )
}
