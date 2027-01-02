import { expect, it } from 'vitest'
import type { Download } from '@/services/downloadsService'
import { describe as about, outcome } from './QueueView'

const job = (over: Partial<Download>) => ({ kind: 'serie', source_script: 'movix', options: { lang: 'VF', season: '7' }, selection: {}, progress: {}, ...over }) as Download

it('what was asked: « 4K » when it was chosen', () => {
  expect(about(job({ selection: { episodes: [1, 2, 3] } }))).toBe('Saison 7 · VF · épisodes 1–3')
  expect(about(job({ kind: 'film', options: { lang: 'VF', quality: '4K' } }))).toBe('VF · 4K')
})

it('what came: the pictures obtained, the files movix has nothing better for', () => {
  expect(outcome(job({ progress: { items_done: 24, qualities: { '720p': 4, '4K': 1, '1080p': 19 }, result: { ok: 24, failed: 0, skipped: 0 } } })))
    .toBe('24 téléchargés · 4K (1), 1080p (19), 720p (4)')
  expect(outcome(job({ progress: { items_done: 20, items_kept: 3, items_skipped: 1, qualities: { '1080p': 20 }, result: { ok: 20, failed: 0, skipped: 4 } } })))
    .toBe('20 téléchargés · 1080p · 1 déjà présent · 3 gardés : rien de mieux sur movix')
  expect(outcome(job({ kind: 'film', progress: { items_kept: 1, result: { ok: 0, failed: 0, skipped: 1 } } }))).toBe('Rien de mieux sur movix : fichier gardé')
  // Stopped before the end: no result yet
  expect(outcome(job({ progress: { items_done: 1, items_kept: 2, items_skipped: 1 } }))).toBe('1 téléchargé · 1 déjà présent · 2 gardés : rien de mieux sur movix')
  // The other sites say nothing of the picture
  expect(outcome(job({ source_script: 'anisama', progress: { result: { ok: 2, failed: 0, skipped: 1 } } }))).toBe('2 téléchargés · 1 déjà présent')
  expect(outcome(job({}))).toBe('')
})
