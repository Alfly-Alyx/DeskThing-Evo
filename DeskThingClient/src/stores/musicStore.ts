import { create } from 'zustand'
import {
  AUDIO_REQUESTS,
  ClientPlatformIDs,
  DeviceToDeskthingData,
  SongData,
  SongEvent
} from '@deskthing/types'
import useWebSocketStore from './websocketStore'
import { useMappingStore } from './mappingStore'
import { SocketData, SocketMusic } from '@src/types'
import Logger from '@src/utils/Logger'
import { useSettingsStore } from './settingsStore'
import { getDisplayableMediaText } from '@src/utils/mediaTitle'

/**
 * The `useMusicStore` is a Zustand store that manages the state of the music player.
 * It provides various actions to control the music playback, such as playing, pausing, seeking, and more.
 * The store also updates the UI icons based on the current state of the music player.
 */
export interface MusicState {
  song?: SongData | null
  setSong: (song: SongData) => void
  requestMusicData: (force?: boolean) => void
  next: () => void
  previous: () => void
  rewind: () => void
  fastForward: () => void
  play: () => void
  pause: () => void
  seek: (position: number) => void
  like: () => void
  setVolume: (volume: number) => void
  adjustVolume: (delta: number) => void
  toggleMute: () => void
  setRepeat: (state: 'context' | 'track' | 'off') => void
  setShuffle: () => void
}

const PLAYBACK_INTENT_MAX_AGE = 2500
const PLAYBACK_INTENT_MIN_HOLD = 900
const SEEK_INTENT_MAX_AGE = 10000
let playbackIntent: { isPlaying: boolean; requestedAt: number } | null = null
let seekIntent: {
  position: number
  requestedAt: number
  trackName?: string | null
  duration?: number | null
} | null = null
// After Next/Previous, a player can republish one late sample of the track it
// is leaving. Until another track arrives, such a sample must not pull the bar
// back to the old position. Identified by id when the player provides one.
const TRACK_INTENT_MAX_AGE = 10000
const TRACK_INTENT_STALE_MARGIN = 3000
let trackIntent: { id?: string | null; trackName?: string | null; requestedAt: number } | null =
  null

const rememberTrackIntent = (song?: SongData | null): void => {
  trackIntent = { id: song?.id, trackName: song?.track_name, requestedAt: Date.now() }
}

export const useMusicStore = create<MusicState>((set, get) => ({
  song: null,
  setSong: (newData) => {
    newData = {
      ...newData,
      track_name: getDisplayableMediaText(newData.track_name),
      album: getDisplayableMediaText(newData.album),
      artist: getDisplayableMediaText(newData.artist)
    }

    if (newData.is_playing !== undefined && playbackIntent) {
      const intentAge = Date.now() - playbackIntent.requestedAt
      if (intentAge > PLAYBACK_INTENT_MAX_AGE) {
        playbackIntent = null
      } else if (
        newData.is_playing === playbackIntent.isPlaying &&
        intentAge >= PLAYBACK_INTENT_MIN_HOLD
      ) {
        // The player has confirmed the requested state. Future external
        // changes can be displayed normally again.
        playbackIntent = null
      } else if (newData.is_playing !== playbackIntent.isPlaying) {
        // Media APIs often publish one or two stale samples just after a
        // play/pause command. Keep the requested icon until confirmation so
        // the control does not flash play -> pause -> play (or the reverse).
        newData = { ...newData, is_playing: playbackIntent.isPlaying }
      }
    }
    Logger.info(`Received song ${newData.id}`)
    const currentSong = get().song

    if (trackIntent && newData.track_progress != null) {
      const intentAge = Date.now() - trackIntent.requestedAt
      const sameTrack =
        trackIntent.id && newData.id
          ? trackIntent.id === newData.id
          : Boolean(trackIntent.trackName) && trackIntent.trackName === newData.track_name
      if (intentAge > TRACK_INTENT_MAX_AGE || !sameTrack) {
        trackIntent = null
      } else if (Number(newData.track_progress) > intentAge + TRACK_INTENT_STALE_MARGIN) {
        newData = { ...newData, track_progress: newData.is_playing ? Math.max(0, intentAge) : 0 }
      } else {
        // The same track restarted (Previous near its start): confirmed.
        trackIntent = null
      }
    }

    if (seekIntent && newData.track_progress != null) {
      const intentAge = Date.now() - seekIntent.requestedAt
      const trackChanged =
        Boolean(seekIntent.trackName) &&
        Boolean(newData.track_name) &&
        seekIntent.trackName !== newData.track_name
      const durationChanged =
        Number(seekIntent.duration) > 0 &&
        Number(newData.track_duration) > 0 &&
        Number(seekIntent.duration) !== Number(newData.track_duration)

      if (intentAge > SEEK_INTENT_MAX_AGE || trackChanged || durationChanged) {
        seekIntent = null
      } else {
        // Firefox can acknowledge the seek and then republish one stale
        // pre-seek sample several seconds later. Keep the requested position
        // authoritative long enough for its GSMTC timeline to settle.
        const expectedProgress = seekIntent.position +
          (newData.is_playing ? Math.max(0, intentAge) : 0)
        const duration = Number(newData.track_duration) || Number(seekIntent.duration) || 0
        newData = {
          ...newData,
          track_progress:
            duration > 0 ? Math.min(expectedProgress, duration) : expectedProgress
        }
      }
    }

    // Encoding the url for use by the app
    if (newData.thumbnail) {
      // Handle any http urls
      if (newData.thumbnail.startsWith('http')) {
        const context = useSettingsStore.getState().manifest?.context
        if (context.id == ClientPlatformIDs.CarThing || context.ip == 'localhost') {
          if (!newData.thumbnail.includes(`${context.ip}:${context.port}`)) {
            newData.thumbnail = `http://${context.ip}:${context.port}/proxy/v1?url=${encodeURIComponent(newData.thumbnail)}`
          }
        }
      } else if (newData.thumbnail.startsWith('/')) {
        const context = useSettingsStore.getState().manifest?.context
        newData.thumbnail = `http://${context.ip}:${context.port}${newData.thumbnail}`
      }
    }

    if (!currentSong) {
      set({ song: newData })
      return
    }

    const hasChanges = Object.keys(newData).some((key) => newData[key] !== currentSong[key])

    if (hasChanges) {
      set({ song: { ...currentSong, ...newData } as SongData })
    }

    const updateIcons = async () => {
      const updateIcon = useMappingStore.getState().updateIcon
      newData?.is_playing !== undefined && updateIcon('play', newData?.is_playing ? 'pause' : '')
      newData?.repeat_state !== undefined &&
        updateIcon(
          'repeat',
          newData?.repeat_state == 'context'
            ? 'repeatActive'
            : newData?.repeat_state == 'off'
              ? 'repeatDisabled'
              : ''
        )
      newData?.shuffle_state !== undefined &&
        updateIcon('shuffle', newData?.shuffle_state ? '' : 'shuffleDisabled')
    }

    updateIcons()
  },

  requestMusicData: (force?: boolean) => {
    createWSAction({
      request: AUDIO_REQUESTS.SONG,
      app: 'music',
      type: SongEvent.GET,
      payload: force
    })
  },

  next: () => {
    const previousState = get().song
    rememberTrackIntent(previousState)
    set({ song: { ...previousState, track_progress: 0 } })
    createWSAction({
      request: AUDIO_REQUESTS.NEXT,
      app: 'music',
      type: SongEvent.SET,
      payload: previousState.id
    }).catch(() => {
      set({ song: previousState })
    })
  },

  previous: () => {
    const previousState = get().song
    rememberTrackIntent(previousState)
    set({ song: { ...previousState, track_progress: 0 } })
    createWSAction({ request: AUDIO_REQUESTS.PREVIOUS, app: 'music', type: SongEvent.SET }).catch(
      () => {
        set({ song: previousState })
      }
    )
  },

  rewind: () => {
    const previousState = get().song
    set({
      // Back 15 s, never before the start (Math.min sent the bar to 0 or below).
      song: { ...previousState, track_progress: Math.max(previousState.track_progress - 15000, 0) }
    })
    createWSAction({ request: AUDIO_REQUESTS.REWIND, app: 'music', type: SongEvent.SET }).catch(
      () => {
        set({ song: previousState })
      }
    )
  },

  fastForward: () => {
    const previousState = get().song
    const duration = Number(previousState.track_duration) || 0
    const forward = previousState.track_progress + 15000
    set({ song: { ...previousState, track_progress: duration > 0 ? Math.min(forward, duration) : forward } })
    createWSAction({
      request: AUDIO_REQUESTS.FAST_FORWARD,
      app: 'music',
      type: SongEvent.SET
    }).catch(() => {
      set({ song: previousState })
    })
  },

  play: () => {
    const previousState = get().song
    playbackIntent = { isPlaying: true, requestedAt: Date.now() }
    set({ song: { ...previousState, is_playing: true } })
    createWSAction({ request: AUDIO_REQUESTS.PLAY, app: 'music', type: SongEvent.SET }).catch(
      () => {
        playbackIntent = null
        set({ song: previousState })
      }
    )
  },

  pause: () => {
    const previousState = get().song
    playbackIntent = { isPlaying: false, requestedAt: Date.now() }
    set({ song: { ...previousState, is_playing: false } })
    createWSAction({ request: AUDIO_REQUESTS.PAUSE, app: 'music', type: SongEvent.SET }).catch(
      () => {
        playbackIntent = null
        set({ song: previousState })
      }
    )
  },

  seek: (position: number) => {
    trackIntent = null
    const previousState = get().song
    seekIntent = {
      position,
      requestedAt: Date.now(),
      trackName: previousState?.track_name,
      duration: previousState?.track_duration
    }
    set({ song: { ...get().song, track_progress: position } })
    createWSAction({
      request: AUDIO_REQUESTS.SEEK,
      payload: position,
      app: 'music',
      type: SongEvent.SET
    }).catch(() => {
      seekIntent = null
      set({ song: previousState })
    })
  },

  like: () => {
    const previousState = get().song
    set({ song: { ...previousState, liked: !previousState.liked } })
    createWSAction({
      request: AUDIO_REQUESTS.LIKE,
      payload: !previousState.liked,
      app: 'music',
      type: SongEvent.SET
    }).catch(() => {
      set({ song: previousState })
    })
  },

  setVolume: (volume: number) => {
    const previousState = get().song
    set({ song: { ...get().song, volume: volume } })
    createWSAction({
      request: AUDIO_REQUESTS.VOLUME,
      payload: volume,
      app: 'music',
      type: SongEvent.SET
    }).catch(() => {
      set({ song: previousState })
    })
  },

  adjustVolume: (delta: number) => {
    const step = Math.min(10, Math.max(-10, Math.round(delta)))
    if (step === 0) return

    // Values around 1000 are private Evo commands for relative changes. The
    // Windows service sends the authoritative system level back. Do not guess
    // that value locally: accelerated turns can otherwise make the bar jump
    // forwards and backwards while the native updates are arriving.
    useWebSocketStore.getState().send({
      request: AUDIO_REQUESTS.VOLUME,
      payload: 1000 + step,
      app: 'music',
      type: SongEvent.SET
    })
  },

  toggleMute: () => {
    createWSAction({
      request: AUDIO_REQUESTS.VOLUME,
      payload: -1,
      app: 'music',
      type: SongEvent.SET
    })
  },

  setRepeat: (state: 'context' | 'all' | 'track' | 'off') => {
    const previousState = get().song

    if (state == 'context') {
      state = 'all'
    }

    set({ song: { ...previousState, repeat_state: state } as SongData })
    createWSAction({
      request: AUDIO_REQUESTS.REPEAT,
      payload: state,
      app: 'music',
      type: SongEvent.SET
    }).catch(() => {
      set({ song: previousState })
    })
  },

  setShuffle: () => {
    const previousState = get().song
    set({ song: { ...previousState, shuffle_state: !previousState.shuffle_state } })
    createWSAction({
      request: AUDIO_REQUESTS.SHUFFLE,
      payload: !previousState.shuffle_state,
      app: 'music',
      type: SongEvent.SET
    }).catch(() => {
      set({ song: previousState })
    })
  }
}))
const debounceTimers: { [key in AUDIO_REQUESTS]?: NodeJS.Timeout } = {}

const createWSAction = async (
  songData: Extract<DeviceToDeskthingData, { app: 'music' }>
): Promise<void> => {
  try {
    const send = useWebSocketStore.getState().send

    // Clear any existing timeout for this request type
    if (debounceTimers[songData.request]) {
      clearTimeout(debounceTimers[songData.request])
      // Set a new timeout
      debounceTimers[songData.request] = setTimeout(() => {
        send(songData)
        delete debounceTimers[songData.request]
      }, 300) // 100ms debounce delay
    } else {
      // send first then wait on second
      send(songData)

      debounceTimers[songData.request] = setTimeout(() => {
        // do nothing timer
        delete debounceTimers[songData.request]
      }, 300) // 100ms debounce delay
    }
  } catch (error) {
    throw error
  }
}

export function isSocketMusic(data: SocketData): data is SocketMusic {
  return data.app === 'client' && data.type === 'song'
}
