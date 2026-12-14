import { describe, expect, it } from 'vitest'
import type { MediaVersion } from '@/types'
import { pickEpisodeVersion, pickVersion, versionDetails, versionLang } from './filmVersions'

const v = (id: string, audio: MediaVersion['audio'], height: number | null, extra: Partial<MediaVersion> = {}): MediaVersion => ({
  id, filePath: `/media/films/${id}.mkv`, fileSize: null, duration: null, label: id, languages: null, quality: null,
  height, audio, main: id === 'a', ...extra,
})

describe('pickVersion', () => {
  const vf = v('a', 'fr', 1080)
  const vostfr = v('b', 'vo', 2160)
  const multi = v('c', 'multi', 1080)

  it('keeps the version chosen on this device', () => {
    expect(pickVersion([vf, vostfr, multi], 'b', 'fr')?.id).toBe('b')
  })

  it('a choice that is gone: picks again', () => {
    expect(pickVersion([vf, vostfr], 'zzz', 'fr')?.id).toBe('a')
  })

  it('follows the sound this device listens to, MULTi counting for both', () => {
    expect(pickVersion([vf, vostfr], null, 'vo')?.id).toBe('b')
    expect(pickVersion([vf, vostfr], null, 'fr')?.id).toBe('a')
    expect(pickVersion([vostfr, multi], null, 'fr')?.id).toBe('c')
  })

  it('nothing said: French, best picture first, MULTi before French alone at the same picture', () => {
    expect(pickVersion([vf, vostfr], null, null)?.id).toBe('a')
    expect(pickVersion([vf, multi], null, null)?.id).toBe('c')
    expect(pickVersion([vf, v('d', 'fr', 2160)], null, null)?.id).toBe('d')
  })

  it('no version with that sound, or languages unknown: the best picture', () => {
    expect(pickVersion([v('x', null, 720), v('y', null, 1080)], null, 'fr')?.id).toBe('y')
    expect(pickVersion([v('x', null, null), v('y', null, null)], null, 'fr')?.id).toBe('x')
    expect(pickVersion([], null, 'fr')).toBeUndefined()
  })
})

describe('versionDetails', () => {
  it('duration and size, or nothing', () => {
    const fmt = (s: number) => `${s}s`
    const bytes = (n: number) => `${n}B`
    expect(versionDetails(v('a', 'fr', 1080, { duration: 90, fileSize: 10 }), fmt, bytes)).toBe('90s · 10B')
    expect(versionDetails(v('a', 'fr', 1080), fmt, bytes)).toBeUndefined()
  })
})

describe('pickEpisodeVersion (series in VF and in VOSTFR)', () => {
  const vf = v('a', 'fr', null, { label: 'VF', languages: 'VF' })
  const vostfr = v('b', 'vo', null, { label: 'VOSTFR', languages: 'VOSTFR' })

  it('the series\' language first, whatever the sound of the device', () => {
    expect(pickEpisodeVersion([vf, vostfr], 'VOSTFR', 'fr')?.id).toBe('b')
    expect(pickEpisodeVersion([vf, vostfr], 'VF', 'vo')?.id).toBe('a')
  })

  it('an episode without that language: the sound of the device, else French', () => {
    expect(pickEpisodeVersion([vf, vostfr], 'MULTi', 'vo')?.id).toBe('b')
    expect(pickEpisodeVersion([vostfr, vf], null, null)?.id).toBe('a')
    expect(pickEpisodeVersion([], 'VF', null)).toBeUndefined()
  })

  it('a version without a language is known by its label', () => {
    expect(versionLang({ languages: null, label: '1080p' })).toBe('1080p')
    expect(versionLang(vostfr)).toBe('VOSTFR')
  })
})
