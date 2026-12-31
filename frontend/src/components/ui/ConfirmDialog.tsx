import { useCallback, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { frenchSpaces } from '@/utils'
import Button from './Button'
import { PasswordEye } from './PasswordField'
import { ConfirmContext, type Confirm, type ConfirmOptions } from './useConfirm'
import { useModal, usePresence } from './useSheetLifecycle'

interface Pending extends ConfirmOptions { resolve: (ok: boolean) => void }

/**
 * Replacement for window.confirm(): the iOS 26 / macOS 26 alert, centred on every
 * device (destructive: red label, "Annuler" has the focus; else the blue button).
 */
export function ConfirmProvider({ children }: { children: React.ReactNode }) {
  const [pending, setPending] = useState<Pending | null>(null)
  const [pw, setPw]           = useState('')
  const [pwError, setPwError] = useState<string | null>(null)
  const [busy, setBusy]       = useState(false)

  const confirm = useCallback<Confirm>((options) => new Promise<boolean>((resolve) => {
    setPw(''); setPwError(null); setBusy(false)
    setPending({ ...options, resolve })
  }), [])

  const close = useCallback((ok: boolean) => {
    setPw('')
    setPending((p) => { p?.resolve(ok); return null })
  }, [])

  const accept = useCallback(async () => {
    if (!pending?.password) { close(true); return }
    if (!pw || busy) return
    setBusy(true); setPwError(null)
    const error = await pending.password.submit(pw).catch((e: Error) => e.message || 'Erreur')
    setBusy(false)
    if (error) { setPwError(error); setPw('') }
    else close(true)
  }, [pending, pw, busy, close])

  return (
    <ConfirmContext.Provider value={confirm}>
      {children}
      <ConfirmView
        pending={pending} pw={pw} setPw={(v) => { setPw(v); setPwError(null) }} pwError={pwError} busy={busy}
        onCancel={() => { if (!busy) close(false) }} onAccept={() => void accept()}
      />
    </ConfirmContext.Provider>
  )
}

interface ViewProps {
  pending:  Pending | null
  pw:       string
  setPw:    (v: string) => void
  pwError:  string | null
  busy:     boolean
  onCancel: () => void
  onAccept: () => void
}

function ConfirmView({ pending, pw, setPw, pwError, busy, onCancel, onAccept }: ViewProps) {
  const open = !!pending
  // Keep the last content while the closing animation runs
  const last = useRef<Pending | null>(null)
  if (pending) last.current = pending
  const p = pending ?? last.current
  const { mounted, closing } = usePresence(open, 200)
  // The question whose password is shown: hidden again at the next one
  const [seen, setSeen] = useState<Pending | null>(null)
  const shown = !!p && seen === p
  const cancelRef = useRef<HTMLButtonElement>(null)
  const confirmRef = useRef<HTMLButtonElement>(null)
  const pwRef = useRef<HTMLInputElement>(null)
  const focus = p?.password ? pwRef : p?.danger ? cancelRef : confirmRef
  const ref = useModal(open, onCancel, focus)
  const titleId = useId()
  const msgId = useId()
  if (!mounted || !p) return null

  const confirmLabel = p.confirmLabel ?? 'Confirmer'
  const cancelLabel = p.cancelLabel ?? 'Annuler'

  const details = p.details && p.details.length > 0 && (
    <ul className="mt-3 max-h-36 overflow-y-auto rounded-control bg-fill2 px-3 py-2 text-subhead text-label2 space-y-0.5 font-mono">
      {p.details.slice(0, 50).map((d) => <li key={d} className="truncate" title={d}>{d}</li>)}
      {p.details.length > 50 && <li>… et {p.details.length - 50} autre(s)</li>}
    </ul>
  )

  const password = p.password && (
    <form className="mt-3" onSubmit={(e) => { e.preventDefault(); onAccept() }}>
      <label htmlFor="confirm-password" className="block text-subhead text-label2 mb-1.5">{p.password.label}</label>
      <div className="relative">
        <input
          ref={pwRef}
          id="confirm-password"
          type={shown ? 'text' : 'password'}
          name="server-password"
          autoComplete="new-password"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          value={pw}
          disabled={busy}
          onChange={(e) => setPw(e.target.value)}
          aria-invalid={!!pwError}
          aria-describedby={pwError ? 'confirm-password-error' : undefined}
          className="w-full min-h-[44px] md:min-h-control pl-3.5 pr-11 md:pr-9 rounded-pill bg-fill text-label outline-hidden focus:shadow-[0_0_0_3px_color-mix(in_srgb,var(--accent)_35%,transparent)] max-md:text-[17px] [&::-ms-reveal]:hidden"
        />
        <PasswordEye shown={shown} onToggle={() => setSeen(shown ? null : p)}
          className="absolute right-0 md:right-1 top-1/2 -translate-y-1/2 size-[44px] md:size-[calc(var(--control-h)-6px)] md:[&>svg]:size-[16px]" />
      </div>
      {pwError && <p id="confirm-password-error" role="alert" className="text-subhead text-danger-text mt-1.5">{pwError}</p>}
      {/* Enter submits */}
      <button type="submit" className="hidden" tabIndex={-1} aria-hidden="true" />
    </form>
  )

  // iOS 26 alert buttons (kit: 48 pt capsules, 8 pt apart): side by side when both
  // labels fit, else stacked with « Annuler » at the bottom (wrap-reverse)
  const button = 'flex-[1_1_0%] min-h-[48px] md:min-h-[34px] px-4 text-[17px] md:text-body font-semibold'

  // ── iOS 26 / macOS 26 alert: centred glass card, on every device ──
  return createPortal(
    <div className="fixed inset-0 z-130 grid place-items-center px-4">
      <div className="absolute inset-0" style={{ background: 'var(--overlay)', animation: `nx-fade-in 200ms var(--ease-out) ${closing ? 'reverse' : ''} both` }} onClick={onCancel} />
      <div
        ref={ref} role="alertdialog" aria-modal="true" aria-labelledby={titleId} aria-describedby={p.message ? msgId : undefined}
        className="relative w-full max-w-[300px] md:max-w-[340px] glass-strong rounded-glass p-3.5 text-left"
        style={{ animation: closing ? 'nx-pop 150ms var(--ease-out) reverse both' : 'nx-pop 220ms var(--ease-out) both' }}
      >
        <div className="px-2 pt-2">
          <h2 id={titleId} className="text-headline text-label wrap-break-word">{frenchSpaces(p.title)}</h2>
          {p.message && <div id={msgId} className="text-body text-label2 mt-2.5 wrap-break-word">{typeof p.message === 'string' ? frenchSpaces(p.message) : p.message}</div>}
          {details}
          {password}
        </div>
        <div className="flex flex-wrap-reverse gap-2 mt-6">
          <Button ref={cancelRef} onClick={onCancel} disabled={busy} className={button} style={{ minWidth: 'max-content' }}>
            {cancelLabel}
          </Button>
          <Button
            ref={confirmRef}
            variant={p.danger ? 'destructive' : 'primary'}
            onClick={onAccept}
            loading={busy}
            disabled={!!p.password && !pw}
            className={button}
            style={{ minWidth: 'max-content' }}
          >
            {confirmLabel}
          </Button>
        </div>
      </div>
    </div>,
    document.body,
  )
}
