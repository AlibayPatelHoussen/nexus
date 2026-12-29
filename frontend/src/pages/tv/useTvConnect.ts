import { useCallback, useEffect, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { isAxiosError } from 'axios'
import { tvService, type AskingTv } from '@/services/tvService'
import { serverError } from '@/utils/errorToast'
import { CODE_LENGTH, cleanCode } from './tvCode'

export const TVS_KEY = ['televisions']

/**
 * Connecting a television, on the phone: its code (typed, or in the address its QR code opened), which television it
 * is, then « Connecter » or « Refuser ». Nothing is accepted by itself: a code may come from someone else.
 */
export function useTvConnect(scanned = '') {
  const qc = useQueryClient()
  const [code, setCode] = useState(() => cleanCode(scanned))
  const [tv, setTv] = useState<AskingTv | null>(null)
  const [busy, setBusy] = useState<'look' | 'connect' | 'refuse' | null>(null)
  const [error, setError] = useState<string | null>(null)
  /** The name of the television connected */
  const [done, setDone] = useState<string | null>(null)
  const field = useRef<HTMLInputElement>(null)

  /** Unknown or too old: the code is typed again (the television may show another one by now) */
  const again = useCallback((err: unknown) => {
    setError(serverError(err))
    if (isAxiosError(err) && err.response?.status === 404) { setTv(null); setCode(''); field.current?.focus() }
  }, [])

  const look = useCallback(async (typed: string) => {
    setBusy('look'); setError(null)
    try { setTv(await tvService.asking(typed)) }
    catch (err) { again(err) }
    finally { setBusy(null) }
  }, [again])

  const type = useCallback((typed: string) => {
    setCode(typed); setError(null)
    if (typed.length === CODE_LENGTH) void look(typed)
  }, [look])

  // The QR code: its television at once
  const started = useRef(false)
  useEffect(() => {
    if (started.current) return
    started.current = true
    const first = cleanCode(scanned)
    if (first.length === CODE_LENGTH) void look(first)
  }, [scanned, look])

  const answer = useCallback(async (accept: boolean): Promise<boolean> => {
    if (!tv) return false
    setBusy(accept ? 'connect' : 'refuse'); setError(null)
    try {
      const { name } = await tvService.answer(tv.code, accept)
      if (accept) {
        setDone(name)
        // It opens its session at its next question, a few seconds from now
        for (const wait of [0, 4000]) setTimeout(() => void qc.invalidateQueries({ queryKey: TVS_KEY }), wait)
      }
      return true
    } catch (err) { again(err); return false }
    finally { setBusy(null) }
  }, [tv, qc, again])

  return { code, type, look, tv, busy, error, done, answer, field }
}
