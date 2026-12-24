import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SongData } from '@deskthing/types'
import { SongCache, SongCacheEvents } from '../../../src/main/services/music/songCache'

vi.mock('electron', () => ({
  app: {
    getPath: vi.fn(() => 'C:\\temp')
  }
}))

vi.mock('@server/utils/logger', () => ({
  default: {
    debug: vi.fn()
  }
}))

const createSong = (overrides: Partial<SongData> = {}): SongData =>
  ({
    version: 2,
    id: 'track-1',
    track_name: 'Test track',
    artist: 'Test artist',
    album: 'Test album',
    is_playing: true,
    track_duration: 10_000,
    track_progress: 0,
    abilities: [],
    ...overrides
  }) as SongData

describe('SongCache', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.clearAllMocks()
  })

  it('does not schedule another end event for an already finished track', () => {
    const cache = new SongCache()
    const onSongEnded = vi.fn()
    cache.on(SongCacheEvents.SONG_ENDED, onSongEnded)

    cache.updateSong(createSong({ track_duration: 10_000, track_progress: 10_000 }))
    vi.runOnlyPendingTimers()

    expect(onSongEnded).not.toHaveBeenCalled()
    expect(cache.getCurrentSong()?.id).toBe('track-1')
  })

  it('clears the finished song before notifying listeners', () => {
    const cache = new SongCache()
    const songAtNotification: Array<SongData | null> = []
    cache.on(SongCacheEvents.SONG_ENDED, () => {
      songAtNotification.push(cache.getCurrentSong())
    })

    cache.updateSong(createSong({ track_duration: 10_000, track_progress: 9_900 }))
    vi.advanceTimersByTime(100)

    expect(songAtNotification).toEqual([null])
    expect(cache.getCurrentSong()).toBeNull()
  })

  it('tracks a playing song that starts at zero progress', () => {
    const cache = new SongCache()
    const onSongEnded = vi.fn()
    cache.on(SongCacheEvents.SONG_ENDED, onSongEnded)

    cache.updateSong(createSong({ track_duration: 1_000, track_progress: 0 }))
    vi.advanceTimersByTime(1_000)

    expect(onSongEnded).toHaveBeenCalledOnce()
    expect(cache.getCurrentSong()).toBeNull()
  })
})
