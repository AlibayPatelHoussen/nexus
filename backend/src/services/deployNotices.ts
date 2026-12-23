import fs from 'fs/promises'
import path from 'path'
import { query } from '../config/database'
import { logger } from '../utils/logger'
import { sendPush, type PushMessage } from './push'

/*
 * What the deployment has to tell the admins. scripts/deploy.sh and auto-deploy.sh run outside Nexus: they
 * leave a line in logs/.deploy-notices (what, then its details, separated by tabs), sent from here within a
 * minute, by the version in place or the new one once it has started.
 */

const FILE = () => process.env.DEPLOY_NOTICES_FILE || path.resolve(__dirname, '../../../logs/.deploy-notices')

export function noticeMessage(line: string): PushMessage | null {
  const [what, detail = '', list = ''] = line.split('\t')
  const failed = (body: string): PushMessage => ({ title: 'Mise à jour non installée', body, url: '/settings', tag: 'deploy' })
  switch (what) {
    case 'kept': {
      const files = list.split(',').filter(Boolean)
      const names = files.slice(0, 3).map((f) => path.basename(f)).join(', ') + (files.length > 3 ? ` et ${files.length - 3} autres` : '')
      return {
        title: files.length > 1 ? 'Fichiers modifiés remplacés' : 'Fichier modifié remplacé',
        body: `${names} : la mise à jour a mis la version de GitHub. Ta copie : ${detail}`, url: '/settings', tag: 'deploy-kept',
      }
    }
    case 'ci': return failed(`Les tests de ${detail} ont échoué : Nexus garde la version actuelle.`)
    case 'crash': return failed(`${detail} n’a pas démarré : Nexus est revenu à la version précédente.`)
    case 'failed': return failed(`${detail} a échoué 3 fois : Nexus garde la version actuelle. Détails : logs/auto-deploy.log`)
    case 'diverged': return failed('Des commits faits sur le serveur ne sont pas sur GitHub : envoie-les ou retire-les.')
    default: return null
  }
}

/** Sends the lines waiting; → how many. */
export async function sendDeployNotices(): Promise<number> {
  const file = FILE()
  const taken = `${file}.sending`
  // Taken first: a line written meanwhile waits for the next time (one left by a stop is sent before)
  if (!await fs.access(taken).then(() => true, () => false)) {
    try { await fs.rename(file, taken) } catch { return 0 }
  }
  const messages = (await fs.readFile(taken, 'utf8')).split('\n').map(noticeMessage).filter((m) => m !== null)
  if (messages.length) {
    const { rows } = await query<{ id: string }>(`SELECT id FROM users WHERE role = 'admin'`)
    for (const m of messages) await sendPush(rows.map((r) => r.id), m)
  }
  await fs.rm(taken, { force: true })
  return messages.length
}

export function startDeployNotices() {
  const run = () => { void sendDeployNotices().catch((err: Error) => logger.warn(`Deploy notices: ${err.message}`)) }
  setTimeout(run, 5000).unref()
  setInterval(run, 60_000).unref()
}
