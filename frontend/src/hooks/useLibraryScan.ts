import { useState } from 'react'
import { isAxiosError } from 'axios'
import toast from 'react-hot-toast'
import { mediaService, type ScanResult } from '@/services/mediaService'

const plural = (n: number, one: string, many: string) => `${n} ${n > 1 ? many : one}`

/** What a scan could not do, in one sentence (null: it all went well). */
export function scanProblem(r: ScanResult): string | null {
  if (r.unreachable.length) return 'Le dossier de cette bibliothèque est introuvable ou vide : aucun titre n’a été retiré. Le disque est-il bien branché ?'
  if (r.kept) {
    return `${plural(r.kept, 'titre est introuvable', 'titres sont introuvables')} sur le disque et ${r.kept > 1 ? 'restent' : 'reste'} dans Nexus : le disque est-il bien branché ? Si les fichiers ont été supprimés, « Nettoyer la bibliothèque » (Réglages) retire ces titres.`
  }
  if (r.failed.length) {
    return `Analyse terminée, mais ${plural(r.failed.length, 'élément n’a pas pu être lu', 'éléments n’ont pas pu être lus')} : ${r.failed.slice(0, 3).join(', ')}${r.failed.length > 3 ? '…' : ''}`
  }
  return null
}

/** « Analyser » (admins): scans one library and says what it could not do; `after` refreshes the page. */
export function useLibraryScan(after: () => void) {
  const [scanning, setScanning] = useState(false)
  const scan = async (scanType: string) => {
    setScanning(true)
    try {
      const problem = scanProblem(await mediaService.scan(scanType))
      if (problem) toast.error(problem, { duration: 12_000 })
      else toast.success('Analyse terminée.')
      after()
      setTimeout(after, 4000)   // the artwork of the new titles, looked up in the background
    } catch (err) {
      const status = isAxiosError(err) ? err.response?.status : undefined
      // Cloudflare stops waiting after 100 s: the scan of a large library goes on without it
      if (status === 504 || status === 524) toast('L’analyse continue sur le serveur : les nouveaux titres apparaîtront au fur et à mesure.')
      else toast.error(status === 409 ? 'Une autre analyse est en cours : réessaie dans un instant.' : 'L’analyse n’a pas pu démarrer.')
    } finally { setScanning(false) }
  }
  return { scanning, scan }
}
