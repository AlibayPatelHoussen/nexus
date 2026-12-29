import { useCallback, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { isAxiosError } from 'axios'
import { tvService, type Roku } from '@/services/tvService'
import { serverError } from '@/utils/errorToast'

const ROKUS_KEY = ['rokus']
/** The Roku named by its address, when the search does not find it */
export const BY_ADDRESS = 'address'

/**
 * Nexus putting its app on a Roku: which one, the password chosen on it (kept by the server after the first time), then
 * « Installer ». The search goes on until the chosen one is ready: the sheet follows what is done on the television.
 */
export function useInstallApp(on: boolean) {
  const qc = useQueryClient()
  const [picked, setPicked] = useState<string | null>(null)
  const [host, setHost] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<{ on: 'password' | 'host' | 'form'; text: string } | null>(null)
  /** The password kept by the server is refused: typed again */
  const [changed, setChanged] = useState(false)
  /** The address typed is a Roku whose developer mode is off */
  const [off, setOff] = useState(false)
  /** The Roku the app has just been put on */
  const [done, setDone] = useState<string | null>(null)

  const { data: rokus, isError } = useQuery({
    queryKey: ROKUS_KEY, queryFn: tvService.rokus, enabled: on && !done, staleTime: 0,
    refetchInterval: ({ state }) => {
      const id = picked ?? (state.data?.length === 1 ? state.data[0].id : null)
      if (state.data?.find((r) => r.id === id)?.state !== 'ready') return 3000
      return picked ? false : 15_000 // (chosen because it is alone: another one may still answer)
    },
  })
  // The only one there needs no choice
  const choice = picked ?? (rokus?.length === 1 ? rokus[0].id : rokus && !rokus.length ? BY_ADDRESS : null)
  const roku: Roku | null = rokus?.find((r) => r.id === choice) ?? null
  const askPassword = choice === BY_ADDRESS || (!!roku && roku.state === 'ready' && (!roku.app || changed))
  const ready = choice === BY_ADDRESS ? !!host.trim() && !!password : roku?.state === 'ready' && (!askPassword || !!password)

  const pick = useCallback((id: string) => { setPicked(id); setError(null); setPassword(''); setChanged(false); setOff(false) }, [])

  /** The name of the Roku, once the app is there */
  const install = useCallback(async (): Promise<string | null> => {
    if (!ready || busy) return null
    setBusy(true); setError(null); setOff(false)
    try {
      const { name } = await tvService.install({ ...(roku ? { id: roku.id } : { host: host.trim() }), ...(password && { password }) })
      setDone(name)
      return name
    } catch (err) {
      const code = isAxiosError(err) ? (err.response?.data as { code?: string } | undefined)?.code : undefined
      if (code === 'ROKU_PASSWORD') { setChanged(true); setPassword('') }
      if (code === 'ROKU_OFF') setOff(true)
      setError({ on: code === 'ROKU_PASSWORD' ? 'password' : !roku && (code === 'ROKU_UNKNOWN' || code === 'VALIDATION_ERROR') ? 'host' : 'form', text: serverError(err) })
      void qc.invalidateQueries({ queryKey: ROKUS_KEY })
      return null
    } finally { setBusy(false) }
  }, [ready, busy, roku, host, password, qc])

  return {
    rokus, isError, choice, roku, pick, askPassword, off: off || (!!roku && roku.state !== 'ready' && !roku.app), ready, busy, error, install, done,
    host, typeHost: (v: string) => { setHost(v); setError(null) }, password, typePassword: (v: string) => { setPassword(v); setError(null) },
  }
}
