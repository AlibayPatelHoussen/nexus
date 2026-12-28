import { describe, expect, it } from 'vitest'
import { keyOf, markOf, videoKey, type State } from './offlineVideo'
import type { OfflineVideo } from './offlineIndex'

const video = (over: Partial<OfflineVideo> = {}): OfflineVideo => ({
  mediaId: 'm', episodeId: null, path: '/media/films/A.mp4', title: 'A', label: null, bytes: 0, done: false, at: 0, ...over,
})
const state = (over: Partial<State> = {}): State => ({ videos: {}, active: null, waiting: {}, ...over })

describe('offline videos', () => {
  it('keys a film by its id, an episode by its own', () => {
    expect(keyOf('m')).toBe('m')
    expect(keyOf('m', 'e1')).toBe('e1')
  })

  it('keeps a file under its path, whatever the token', () => {
    expect(videoKey('/media/films/Été & co.mp4')).toBe('/__offline/video?path=%2Fmedia%2Ffilms%2F%C3%89t%C3%A9%20%26%20co.mp4')
  })

  it('tells where a video stands', () => {
    expect(markOf(state(), 'm')).toBeNull()
    expect(markOf(state({ videos: { m: video({ done: true }) } }), 'm')).toEqual({ kind: 'kept' })
    expect(markOf(state({ videos: { m: video() }, active: { key: 'm', done: 25, total: 100 } }), 'm')).toEqual({ kind: 'loading', percent: 25 })
    expect(markOf(state({ videos: { m: video() } }), 'm')).toEqual({ kind: 'waiting', error: null })
    expect(markOf(state({ videos: { m: video() }, waiting: { m: 'Plus de place sur cet appareil' } }), 'm'))
      .toEqual({ kind: 'waiting', error: 'Plus de place sur cet appareil' })
  })
})
