import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { APP_REQUESTS, AUDIO_REQUESTS, SongEvent, type App, SongAbilities, type SongData, type SongData11 } from '@deskthing/types'
import { MusicService } from '../../../src/main/services/music/MusicService'
import type { AppStoreClass } from '@shared/stores/appStore'
import type { SettingsStoreClass } from '@shared/stores/settingsStore'
import type { PlatformStoreClass } from '@shared/stores/platformStore'
const { extractFromImage } = vi.hoisted(() => ({ extractFromImage: vi.fn() }))
const systemVolume = vi.hoisted(() => ({
  handleVolume: vi.fn(),
  stop: vi.fn(),
  onVolume: undefined as undefined | ((volume: number) => void)
}))

vi.mock('../../../src/main/services/music/SystemVolumeService', () => ({
  SystemVolumeService: class {
    handleVolume = systemVolume.handleVolume
    stop = systemVolume.stop
    constructor(onVolume: (volume: number) => void) {
      systemVolume.onVolume = onVolume
    }
  }
}))

vi.mock('electron', () => ({ app: { getPath: vi.fn() } }))
vi.mock('@server/utils/logger', () => ({
  default: {
    info: vi.fn(),
    error: vi.fn(),
    warn: vi.fn(),
    debug: vi.fn(),
    log: vi.fn()
  }
}))
vi.mock('../../../src/main/services/music/ColorExtractor', () => ({
  ColorExtractor: class {
    extractFromImage = extractFromImage
  }
}))

describe('MusicService integrated native audio', () => {
  let service: MusicService
  let selectedSource: string
  let apps: Record<string, App>
  let songListener: (data: { source: string; app: string; payload: SongData }) => Promise<void>
  let settingsListener: (source: string) => Promise<void>
  const sendDataToApp = vi.fn()
  const broadcastToClients = vi.fn()
  const run = vi.fn()
  const saveSetting = vi.fn()

  const song = (trackName: string, volume: number): Extract<SongData, { version: 2 }> => ({
    version: 2,
    id: trackName,
    track_name: trackName,
    artist: 'Artist',
    album: 'Album',
    is_playing: false,
    track_progress: 1000,
    track_duration: 50000,
    volume,
    abilities: [],
    thumbnail: null,
    source: 'untrusted payload source',
    playlist: null,
    playlist_id: null,
    shuffle_state: null,
    repeat_state: 'off',
    device: null,
    device_id: null
  })

  const receive = (source: string, payload: SongData) =>
    songListener({ source, app: 'music', payload })
  const lastBroadcast = (): SongData11 => broadcastToClients.mock.calls.at(-1)?.[0].payload
  const receiveSystemVolume = async (volume: number) => {
    systemVolume.onVolume?.(volume)
    await Promise.resolve()
    await Promise.resolve()
  }

  beforeEach(async () => {
    vi.clearAllMocks()
    run.mockResolvedValue(true)
    extractFromImage.mockReset().mockResolvedValue({})
    vi.useFakeTimers()
    selectedSource = 'spotify'
    const appState = { running: true, enabled: true, timeStarted: 0, prefIndex: 0 }
    apps = { audio: { ...appState, name: 'audio' }, spotify: { ...appState, name: 'spotify' } }
    const appStore = {
      initialize: vi.fn(),
      get: (id: string) => apps[id],
      sendDataToApp,
      run,
      reconcileAudioSource: vi.fn().mockResolvedValue(true),
      onAppMessage: (type: APP_REQUESTS, listener: typeof songListener) => {
        if (type === APP_REQUESTS.SONG) songListener = listener
      }
    } as unknown as AppStoreClass
    const settingsStore = {
      initialize: vi.fn(),
      getSettings: async () => ({
        music_playbackLocation: selectedSource,
        music_refreshInterval: -1
      }),
      saveSetting,
      on: (key: string, listener: typeof settingsListener) => {
        if (key === 'music_playbackLocation') settingsListener = listener
      }
    } as unknown as SettingsStoreClass
    const platformStore = {
      on: vi.fn(),
      broadcastToClients,
      sendDataToClient: vi.fn()
    } as unknown as PlatformStoreClass
    service = new MusicService(settingsStore, appStore, platformStore)
    await service.initialize()
    sendDataToApp.mockClear()
  })

  afterEach(async () => {
    await service.clearCache()
    vi.useRealTimers()
  })

  it.each([998, 1002, -1, 30])(
    'routes volume %s unchanged to the selected native worker',
    async (payload) => {
      selectedSource = 'audio'
      await settingsListener('audio')
      sendDataToApp.mockClear()
      const request = {
        app: 'music',
        type: SongEvent.SET,
        request: AUDIO_REQUESTS.VOLUME,
        payload
      } as const
      await service.handleClientRequest(request)
      expect(sendDataToApp).toHaveBeenCalledExactlyOnceWith('audio', request)
      expect(systemVolume.handleVolume).not.toHaveBeenCalled()
    }
  )

  it.each(['spotify', 'none', 'disabled', 'missing-source'])(
    'keeps Windows volume available without waking audio with source %s',
    async (source) => {
      selectedSource = source
      await settingsListener(source)
      sendDataToApp.mockClear()
      await service.handleClientRequest({
        app: 'music',
        type: SongEvent.SET,
        request: AUDIO_REQUESTS.VOLUME,
        payload: 1002
      })
      expect(systemVolume.handleVolume).toHaveBeenCalledExactlyOnceWith(1002)
      expect(sendDataToApp).not.toHaveBeenCalled()
      expect(run).not.toHaveBeenCalled()
    }
  )

  it('starts the native worker if it is no longer running before dispatching volume', async () => {
    selectedSource = 'audio'
    await settingsListener('audio')
    apps.audio.running = false
    await service.handleClientRequest({
      app: 'music',
      type: SongEvent.SET,
      request: AUDIO_REQUESTS.VOLUME,
      payload: 998
    })
    expect(run).toHaveBeenCalledWith('audio')
    expect(sendDataToApp).toHaveBeenCalledWith('audio', expect.objectContaining({ payload: 998 }))
  })

  it('does not dispatch volume when restarting the selected native worker fails', async () => {
    selectedSource = 'audio'
    await settingsListener('audio')
    apps.audio.running = false
    run.mockResolvedValueOnce(false)
    sendDataToApp.mockClear()
    await service.handleClientRequest({
      app: 'music',
      type: SongEvent.SET,
      request: AUDIO_REQUESTS.VOLUME,
      payload: 998
    })
    expect(sendDataToApp).not.toHaveBeenCalled()
  })

  it('stops the standalone volume bridge when returning to native audio', async () => {
    systemVolume.stop.mockClear()
    await settingsListener('audio')
    expect(systemVolume.stop).toHaveBeenCalledExactlyOnceWith()
  })

  it('keeps the chosen provider volume command available outside Windows', async () => {
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
    Object.defineProperty(process, 'platform', { value: 'darwin' })
    try {
      const request = {
        app: 'music',
        type: SongEvent.SET,
        request: AUDIO_REQUESTS.VOLUME,
        payload: 30
      } as const
      await service.handleClientRequest(request)
      expect(sendDataToApp).toHaveBeenCalledExactlyOnceWith('spotify', request)
      expect(systemVolume.handleVolume).not.toHaveBeenCalled()
      expect(run).not.toHaveBeenCalled()
    } finally {
      Object.defineProperty(process, 'platform', platform)
    }
  })

  it('keeps transport controls on the explicitly selected provider', async () => {
    const request = { app: 'music', type: SongEvent.SET, request: AUDIO_REQUESTS.PAUSE } as const
    await service.handleClientRequest(request)
    expect(sendDataToApp).toHaveBeenCalledWith('spotify', request)
    expect(sendDataToApp.mock.calls.every(([target]) => target === 'spotify')).toBe(true)
  })

  it('preserves an unavailable selection without substituting integrated audio', async () => {
    delete apps.spotify
    await service.handleClientRequest({
      app: 'music',
      type: SongEvent.SET,
      request: AUDIO_REQUESTS.PAUSE
    })
    expect(sendDataToApp).not.toHaveBeenCalled()
    expect(saveSetting).not.toHaveBeenCalled()
  })

  it('does not substitute audio when the chosen provider is stopped', async () => {
    apps.spotify.running = false
    await service.handleClientRequest({
      app: 'music',
      type: SongEvent.SET,
      request: AUDIO_REQUESTS.PLAY
    })
    expect(sendDataToApp).not.toHaveBeenCalled()
    expect(saveSetting).not.toHaveBeenCalled()
  })

  it('keeps none as an explicit empty selection', async () => {
    selectedSource = 'none'
    await settingsListener('none')
    sendDataToApp.mockClear()
    await service.handleClientRequest({
      app: 'music',
      type: SongEvent.SET,
      request: AUDIO_REQUESTS.PLAY
    })
    expect(sendDataToApp).not.toHaveBeenCalled()
    expect(saveSetting).not.toHaveBeenCalled()
    expect(run).not.toHaveBeenCalled()
  })

  it('keeps selected metadata and the actual system volume, including paused tracks', async () => {
    await receiveSystemVolume(40)
    expect(broadcastToClients).not.toHaveBeenCalled()
    await receive('spotify', song('Selected track', 1))
    expect(lastBroadcast()).toMatchObject({
      track_name: 'Selected track',
      volume: 40,
      is_playing: false
    })
    await receiveSystemVolume(42)
    expect(lastBroadcast()).toMatchObject({
      track_name: 'Selected track',
      volume: 42,
      is_playing: false
    })
    await receive('spotify', song('Selected track', 2))
    expect(lastBroadcast()).toMatchObject({ track_name: 'Selected track', volume: 42 })
  })

  it('sends each song update to the clients once, with the v2 abilities filled in', async () => {
    await receive('spotify', song('Selected track', 10))
    broadcastToClients.mockClear()
    await receive('spotify', { ...song('Selected track', 10), track_progress: 4000 })
    expect(broadcastToClients).toHaveBeenCalledTimes(1)
    expect(lastBroadcast()).toMatchObject({ track_progress: 4000, version: 2 })
    expect(lastBroadcast().abilities).toContain(SongAbilities.CHANGE_VOLUME)
    broadcastToClients.mockClear()
    await receive('spotify', { ...song('Selected track', 10), track_progress: 4000 })
    expect(broadcastToClients).toHaveBeenCalledTimes(1)
  })

  it('ignores song metadata from nonselected workers even when their payload claims another source', async () => {
    await receive('spotify', song('Selected track', 10))
    broadcastToClients.mockClear()
    await receive('better-local-audio', { ...song('Wrong track', 20), source: 'spotify' })
    await receive('audio', song('Stale native track', 90))
    expect(broadcastToClients).not.toHaveBeenCalled()
  })

  it('uses integrated audio metadata when it is selected', async () => {
    await settingsListener('audio')
    await receive('audio', song('Local track', 44))
    expect(lastBroadcast()).toMatchObject({ track_name: 'Local track', volume: 44 })
  })

  it('keeps disabled metadata disabled while the system volume control remains available', async () => {
    await receive('spotify', song('Old selected track', 10))
    await settingsListener('disabled')
    broadcastToClients.mockClear()
    await receive('audio', song('Local track', 44))
    expect(broadcastToClients).not.toHaveBeenCalled()
  })

  it('does not commit an old provider after its pending cover completes', async () => {
    let finishCover!: (value: object) => void
    extractFromImage.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishCover = resolve
        })
    )
    const pending = receive('spotify', {
      ...song('Old provider', 10),
      thumbnail: 'https://example.test/cover.png'
    })
    await vi.waitFor(() => expect(extractFromImage).toHaveBeenCalled())
    await settingsListener('audio')
    await receive('audio', song('Current provider', 44))
    finishCover({})
    await pending
    expect(lastBroadcast()).toMatchObject({ track_name: 'Current provider', volume: 44 })
  })

  it('does not restore the previous provider from an in-flight system volume update', async () => {
    await receive('spotify', song('Previous provider', 10))
    broadcastToClients.mockClear()
    systemVolume.onVolume?.(50)
    await settingsListener('audio')
    await receive('audio', song('Current provider', 50))
    expect(
      broadcastToClients.mock.calls.every(
        ([packet]) => packet.payload.track_name === 'Current provider'
      )
    ).toBe(true)
  })

  it('commits the latest native volume when a provider cover completes later', async () => {
    await receive('spotify', song('Selected track', 10))
    await receiveSystemVolume(40)
    let finishCover!: (value: object) => void
    extractFromImage.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishCover = resolve
        })
    )
    const pending = receive('spotify', {
      ...song('Selected track', 10),
      thumbnail: 'https://example.test/cover.png'
    })
    await vi.waitFor(() => expect(extractFromImage).toHaveBeenCalled())
    await receiveSystemVolume(42)
    finishCover({})
    await pending
    expect(lastBroadcast()).toMatchObject({ track_name: 'Selected track', volume: 42 })
  })
})
