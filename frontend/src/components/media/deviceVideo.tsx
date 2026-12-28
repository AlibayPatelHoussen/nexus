import toast from 'react-hot-toast'
import { AlertCircle, ArrowDown, Check } from 'lucide-react'
import { useConfirm } from '@/components/ui/useConfirm'
import { keepVideo, keyOf, offlineVideoSupported, releaseVideo, syncVideos, type OfflineMediaItem, type VideoMark } from '@/services/offlineVideo'
import { readVideos } from '@/services/offlineIndex'
import type { Episode } from '@/types'
import { formatBytes } from '@/utils'

/**
 * « Garder sur cet appareil » for a film or an episode (chosen one by one, kept until removed):
 * the file comes to this device and plays without a connection. Tapped again: removed (or the
 * download stopped); after a failure: retried, or given up.
 */
export function useDeviceVideo() {
  const confirm = useConfirm()
  return async (mark: VideoMark, media: OfflineMediaItem, path: string, episode?: Episode | null) => {
    const key = keyOf(media.id, episode?.id)
    const name = episode ? `l’épisode ${episode.episodeNumber}` : `« ${media.title} »`
    if (!mark) {
      if (!offlineVideoSupported()) { toast.error('Cet appareil ne peut pas garder de vidéos'); return }
      try {
        await keepVideo(media, path, episode)
        toast.success(`${episode ? `Épisode ${episode.episodeNumber}` : media.title} : téléchargement sur cet appareil`)
      } catch (err) {
        toast.error((err as Error).message || 'Impossible de le garder sur cet appareil')
      }
      return
    }
    if (mark.kind === 'waiting' && mark.error) {
      const give = await confirm({
        title: mark.error,
        message: `${name[0].toUpperCase()}${name.slice(1)} sera réessayé à la prochaine connexion. Tu peux aussi l’abandonner.`,
        confirmLabel: 'Abandonner', cancelLabel: 'Réessayer', danger: true,
      })
      if (give) await releaseVideo(key)
      else void syncVideos(key)
      return
    }
    const kept = mark.kind === 'kept'
    const size = readVideos()[key]?.bytes
    const ok = await confirm({
      title: kept ? 'Retirer de cet appareil ?' : 'Arrêter le téléchargement ?',
      message: kept
        ? `${name[0].toUpperCase()}${name.slice(1)} ne se regardera plus sans connexion${size ? ` (${formatBytes(size)} libérés)` : ''}.`
        : `${name[0].toUpperCase()}${name.slice(1)} ne sera pas gardé sur cet appareil.`,
      confirmLabel: kept ? 'Retirer' : 'Arrêter', danger: true,
    })
    if (!ok) return
    await releaseVideo(key)
    if (kept) toast.success('Retiré de cet appareil')
  }
}

/** The state's icon: ↓ (not kept), ✓ (on the device), a ring while it comes, ! after a failure */
export function DeviceMarkIcon({ mark, size = 20 }: { mark: VideoMark; size?: number }) {
  if (!mark) return <ArrowDown size={size} strokeWidth={2.25} aria-hidden="true" />
  if (mark.kind === 'kept') return <Check size={size} strokeWidth={2.5} aria-hidden="true" />
  if (mark.kind === 'waiting' && mark.error) return <AlertCircle size={size} strokeWidth={2.25} aria-hidden="true" />
  const r = size * 0.4
  const c = 2 * Math.PI * r
  const pct = mark.kind === 'loading' ? mark.percent : 0
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="-rotate-90" aria-hidden="true">
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="currentColor" strokeOpacity="0.3" strokeWidth="2" />
      {pct > 0 && <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"
        strokeDasharray={c} strokeDashoffset={c * (1 - pct / 100)} className="transition-[stroke-dashoffset] duration-slow ease-out" />}
    </svg>
  )
}

/** What the state says, for labels */
export function deviceMarkLabel(mark: VideoMark): string {
  if (!mark) return 'Garder sur cet appareil'
  if (mark.kind === 'kept') return 'Sur cet appareil : le retirer'
  if (mark.kind === 'loading') return `Téléchargement sur cet appareil : ${Math.floor(mark.percent)} %`
  return mark.error ? `Pas encore sur cet appareil : ${mark.error}` : 'En attente de téléchargement sur cet appareil'
}
