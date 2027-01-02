import path from 'path'
import { query } from '../config/database'
import { logger } from '../utils/logger'
import { onDownloadFinished, tellOwner, type DownloadRow } from './downloads'
import { sendPush } from './push'
import { isTorrent, langLabel } from './downloadScripts'

/**
 * End of every download, whatever the script: a push notification to the devices of the
 * account that asked for it, and a live toast in its open Nexus — only there: another
 * account's download never notifies anyone else (automatic downloads: the account that
 * switched them on; nobody left: the admins).
 * A followed title's downloads (one follow per title, the same storage for everyone): its owner (who
 * switched it on) always, plus the other accounts that chose « Me prévenir » on it (follow_alerts).
 *   « Film terminé » — « Deadpool & Wolverine · 1080p MULTI »
 * Touching it opens the title in the library (once the rescan found it).
 */

const DONE: Record<DownloadRow['kind'], [string, string]> = {
  film: ['Film terminé', 'Film terminé'],
  serie: ['Épisode terminé', 'Épisodes terminés'],
  anime: ['Épisode terminé', 'Épisodes terminés'],
  manga: ['Chapitre terminé', 'Chapitres terminés'],
  youtube: ['Vidéo terminée', 'Vidéo terminée'],
}

/** « 1080p MULTI » for a torrent, « 1080p VF » from movix (the picture obtained), « VOSTFR » for the others. */
export function versionLabel(row: DownloadRow): string | null {
  const v = (row.options as { version?: { label?: string } }).version
  if (v?.label) return v.label
  if (isTorrent(row.source_script)) {
    // Jobs queued before versions were stored: read it from the release name
    const name = String((row.progress as { item?: string }).item ?? '')
    const res = name.match(/\b(2160p|1080p|720p|480p)\b/i)?.[1]?.toLowerCase()
    const lang = /\bmulti\b/i.test(name) ? 'MULTI' : /\b(vostfr|subfrench)\b/i.test(name) ? 'VOSTFR'
      : /\b(truefrench|french|vff|vfq|vf2)\b/i.test(name) ? 'VF' : null
    return [res, lang].filter(Boolean).join(' ') || null
  }
  const pictures = Object.keys((row.progress as { qualities?: object }).qualities ?? {})
  return [pictures.length === 1 && pictures[0], row.options.lang && langLabel(row.options.lang)].filter(Boolean).join(' ') || null
}

/** « S01E03 », « épisodes 1–4 », « chapitre 12 »… */
function partOf(row: DownloadRow): string | null {
  const part = (row.options as { part?: string }).part
  if (part) return part
  const list = row.selection.episodes ?? row.selection.chapters
  if (!list?.length) return null
  const noun = row.selection.chapters ? 'chapitre' : 'épisode'
  if (list.length === 1) return `${noun} ${list[0]}`
  const sorted = [...list].sort((a, b) => a - b)
  const contiguous = sorted.every((n, i) => i === 0 || n === sorted[i - 1] + 1)
  return contiguous ? `${noun}s ${sorted[0]}–${sorted.at(-1)}` : `${list.length} ${noun}s`
}

export function message(row: DownloadRow) {
  const ok = row.status === 'done'
  const many = (row.selection.episodes?.length ?? row.selection.chapters?.length ?? 1) > 1
  // « Remplacer », and nothing better than the files there
  const { items_done: done, items_kept: kept } = row.progress as { items_done?: number; items_kept?: number }
  const title = !ok ? 'Échec du téléchargement' : kept && !done ? 'Rien de mieux sur movix' : DONE[row.kind][many ? 1 : 0]
  const body = [row.title, partOf(row), versionLabel(row)].filter(Boolean).join(' · ')
  return { ok, title, body: ok ? body : `${body}${row.error ? ` — ${row.error.slice(0, 120)}` : ''}` }
}

/** The library page of what was downloaded, else the queue. */
export async function urlOf(row: DownloadRow): Promise<string> {
  if (row.status !== 'done') return '/downloads?tab=queue'
  if (row.kind === 'youtube') return '/youtube'
  const files = ((row.progress as { files?: string[] }).files ?? []).filter((f) => typeof f === 'string').slice(-200)
  if (files.length) {
    // The file itself (film, episode), its chapter, or a folder holding it (series / manga folder)
    const folders = new Set<string>()
    for (const f of files) for (let d = path.dirname(f); d.length > 1 && folders.size < 600; d = path.dirname(d)) folders.add(d)
    const { rows } = await query<{ id: string; rank: number }>(
      `SELECT id, 0 AS rank FROM media_items WHERE file_path = ANY($1::text[])
       UNION ALL SELECT media_item_id, 1 FROM episodes WHERE file_path = ANY($1::text[])
       UNION ALL SELECT media_item_id, 2 FROM chapters WHERE folder_path = ANY($1::text[]) OR folder_path = ANY($2::text[])
       UNION ALL SELECT id, 3 FROM media_items WHERE file_path = ANY($2::text[])
       ORDER BY rank LIMIT 1`, [files, [...folders]])
    if (rows[0]) return `/media/${rows[0].id}`
  }
  return '/downloads?tab=queue'
}

/** Who gets the push: the account that asked; for a followed title, the accounts that want to be told. */
export async function recipients(row: Pick<DownloadRow, 'created_by' | 'options'>): Promise<string[]> {
  const admins = async () => (await query<{ id: string }>(`SELECT id FROM users WHERE role = 'admin'`)).rows.map((r) => r.id)
  const owner = row.created_by ? [row.created_by] : await admins()
  const follow = row.options.follow
  if (!follow || !/^[0-9a-f-]{36}$/i.test(follow)) return owner
  // Still allowed to see it: the media (« user » accounts), not expired
  const { rows } = await query<{ user_id: string }>(
    `SELECT a.user_id FROM follow_alerts a JOIN users u ON u.id = a.user_id
     WHERE a.follow_id = $1 AND (u.role = 'admin' OR (u.can_media AND (u.expires_at IS NULL OR u.expires_at > NOW())))`, [follow])
  const told = rows.map((r) => r.user_id)
  return [...new Set([...owner, ...told])]
}

const LIBRARY_WAIT_MS = () => Number(process.env.DOWNLOAD_NOTIFY_WAIT_MS) || 90_000

onDownloadFinished((row, libraryUpdated) => {
  void (async () => {
    // Wait for the library to know the new files, so the notification can open them (at most 90 s)
    await Promise.race([libraryUpdated, new Promise((r) => setTimeout(r, LIBRARY_WAIT_MS()).unref())])
    const url = await urlOf(row).catch(() => '/downloads?tab=queue')
    const { ok, title, body } = message(row)
    tellOwner(row, 'download:finished', { id: row.id, ok, title, body, url })
    const to = await recipients(row)
    if (to.length) await sendPush(to, { title, body, url, tag: `download-${row.id}` })
  })().catch((err: Error) => logger.warn(`Download notification: ${err.message}`))
})
