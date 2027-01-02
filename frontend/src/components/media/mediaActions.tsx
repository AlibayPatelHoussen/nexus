import { useNavigate } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import { Check, Info, Play, Plus, RefreshCw, Trash2 } from 'lucide-react'
import toast from 'react-hot-toast'
import type { MediaItem } from '@/types'
import { useFavorites } from '@/hooks/useFavorites'
import { useAuthStore } from '@/stores/authStore'
import { api } from '@/services/api'
import { useConfirm } from '@/components/ui/useConfirm'
import { filesService } from '@/services/filesService'
import { serverError, showError } from '@/utils/errorToast'
import type { MenuItem } from '@/components/ui/ContextMenu'
import { canReplace, useReplaceStore } from './replaceStore'

export const isReading = (t: string) => t === 'manga' || t === 'webtoon'
export const rating = (r: number | null | undefined) =>
  r != null && Number(r) > 0 ? Number(r).toLocaleString('fr-FR', { minimumFractionDigits: 1, maximumFractionDigits: 1 }) : null

/**
 * « Supprimer de la bibliothèque » (admins): the title everywhere — files, library, downloads,
 * follow; a film with all its versions. `version` deletes only that file of the film (« Supprimer
 * cette version »). Files Nexus may not delete are forced with the server's sudo password.
 * Resolves true once deleted.
 */
export function useDeleteFromLibrary() {
  const qc = useQueryClient()
  const confirm = useConfirm()

  return async (item: Pick<MediaItem, 'id' | 'title' | 'type'>, version?: { id: string; label: string }): Promise<boolean> => {
    const id = version?.id ?? item.id
    const url = `/media/${id}${version ? '?only=1' : ''}`
    const name = version ? `la version « ${version.label} » de « ${item.title} »` : `« ${item.title} »`
    const ok = await confirm({
      title: `Supprimer ${name} ?`,
      message: version
        ? 'Ce fichier est supprimé du disque (avec ses sous-titres). Le film reste dans la bibliothèque avec ses autres versions, ' +
          'la progression et ma liste aussi. C’est définitif.'
        : 'Le titre est supprimé partout : ses fichiers sur le disque, la bibliothèque, ses téléchargements et son suivi ' +
          `des nouveaux ${isReading(item.type) ? 'chapitres' : 'épisodes'}. C’est définitif. Nexus retient ce que chacun a ${isReading(item.type) ? 'lu' : 'vu'} : ` +
          'si le titre revient, tout est retrouvé.',
      confirmLabel: 'Supprimer',
      danger: true,
    })
    if (!ok) return false
    const done = () => {
      toast.success(version ? `Version « ${version.label} » supprimée` : `« ${item.title} » supprimé`)
      for (const key of ['media', 'downloads', 'follows']) void qc.invalidateQueries({ queryKey: [key] })
    }
    try {
      await api.delete(url)
      done()
      return true
    } catch (err) {
      const data = (err as { response?: { data?: { code?: string; details?: { paths?: string[] } } } })?.response?.data
      const paths = data?.details?.paths ?? []
      if (data?.code !== 'NEEDS_PASSWORD' || !paths.length) { showError('Suppression impossible', serverError(err)); return false }
      // Files owned by root…: forced with the server's sudo password, then deleted everywhere
      const forced = await confirm({
        title: `Forcer la suppression de ${name} ?`,
        message: 'Nexus n’a pas les droits pour supprimer ces fichiers (ils appartiennent à un autre utilisateur, souvent root). ' +
                 'Entre le mot de passe du serveur (celui que tu utilises pour sudo) pour les supprimer quand même. Il n’est pas enregistré.',
        details: paths,
        confirmLabel: 'Supprimer',
        danger: true,
        password: {
          label: 'Mot de passe du serveur (sudo)',
          submit: async (password) => {
            try {
              const { failed } = await filesService.deleteElevated(paths, password)
              if (failed.length) return failed[0].error
              // 404: removing the files already removed the title (and its downloads, follow)
              await api.delete(url, { validateStatus: (s) => s === 200 || s === 404 })
              return null
            } catch (e) { return serverError(e) }
          },
        },
      })
      if (forced) { done(); return true }
      showError('Suppression impossible', serverError(err))
      return false
    }
  }
}

/**
 * « Supprimer » on episodes (each with its versions) or chapters of a title (admins): their files on the disk
 * and their rows; the title, its other episodes / chapters, downloads and follow stay. Forced with the server's
 * sudo password when Nexus may not delete them. Resolves true once deleted.
 */
export function useDeleteParts() {
  const qc = useQueryClient()
  const confirm = useConfirm()

  return async (mediaId: string, kind: 'episodes' | 'chapters', ids: string[], name: string): Promise<boolean> => {
    if (!ids.length) return false
    const url = `/media/${encodeURIComponent(mediaId)}/${kind}/delete`
    const episodes = kind === 'episodes'
    const ok = await confirm({
      title: `Supprimer ${name} ?`,
      message: (episodes
        ? 'Les fichiers sont supprimés du disque, dans toutes leurs langues (VF, VOSTFR…), avec leurs sous-titres. '
        : 'Les fichiers sont supprimés du disque. ') +
        `Le titre reste dans la bibliothèque avec le reste, son suivi aussi. C’est définitif. S’ils reviennent, Nexus sait ce que chacun en a ${episodes ? 'vu' : 'lu'}.`,
      confirmLabel: 'Supprimer',
      danger: true,
    })
    if (!ok) return false
    const done = () => {
      toast.success(`${name.charAt(0).toUpperCase()}${name.slice(1)} supprimé${ids.length > 1 ? 's' : ''}`)
      for (const key of [['media', mediaId], ['media'], ['episodes-progress', mediaId], ['reading', mediaId]]) void qc.invalidateQueries({ queryKey: key })
    }
    try {
      await api.post(url, { ids })
      done()
      return true
    } catch (err) {
      const data = (err as { response?: { data?: { code?: string; details?: { paths?: string[] } } } })?.response?.data
      const paths = data?.details?.paths ?? []
      if (data?.code !== 'NEEDS_PASSWORD' || !paths.length) { showError('Suppression impossible', serverError(err)); return false }
      const forced = await confirm({
        title: `Forcer la suppression de ${name} ?`,
        message: 'Nexus n’a pas les droits pour supprimer ces fichiers (ils appartiennent à un autre utilisateur, souvent root). ' +
                 'Entre le mot de passe du serveur (celui que tu utilises pour sudo) pour les supprimer quand même. Il n’est pas enregistré.',
        details: paths,
        confirmLabel: 'Supprimer',
        danger: true,
        password: {
          label: 'Mot de passe du serveur (sudo)',
          submit: async (password) => {
            try {
              const { failed } = await filesService.deleteElevated(paths, password)
              if (failed.length) return failed[0].error
              // The files gone: the rows go with this second call (404 when the scan already forgot them)
              await api.post(url, { ids }, { validateStatus: (s) => s === 200 || s === 404 })
              return null
            } catch (e) { return serverError(e) }
          },
        },
      })
      if (forced) { done(); return true }
      showError('Suppression impossible', serverError(err))
      return false
    }
  }
}

/** Menu of a title (right click on desktop, long press on touch). */
export function useMediaActions() {
  const navigate = useNavigate()
  const isAdmin = useAuthStore((s) => s.user?.role === 'admin')
  const favorites = useFavorites()
  const remove = useDeleteFromLibrary()
  const replace = useReplaceStore((s) => s.replace)

  return (item: MediaItem): MenuItem[] => [
    { label: isReading(item.type) ? 'Lire' : 'Lecture', icon: <Play />, onSelect: () => navigate(isReading(item.type) ? `/media/${item.id}` : `/player/${item.id}`) },
    { label: 'Plus d’infos', icon: <Info />, onSelect: () => navigate(`/media/${item.id}`) },
    favorites.isFav(item.id)
      ? { label: 'Retirer de ma liste', icon: <Check />, onSelect: () => favorites.toggle(item) }
      : { label: 'Ajouter à ma liste', icon: <Plus />, onSelect: () => favorites.toggle(item) },
    ...(canReplace(item, isAdmin) ? [{ label: 'Remplacer…', icon: <RefreshCw />, onSelect: () => replace(item) }] : []),
    ...(isAdmin ? [
      { separator: true } as const,
      { label: 'Supprimer de la bibliothèque…', icon: <Trash2 />, destructive: true, onSelect: () => { void remove(item) } },
    ] : []),
  ]
}
