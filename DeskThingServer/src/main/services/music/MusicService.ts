import {
  SongData,
  MusicEventPayloads,
  APP_REQUESTS,
  DESKTHING_DEVICE,
  SongEvent,
  AUDIO_REQUESTS,
  Client,
  DeviceToDeskthingData,
  LOGGING_LEVELS,
  SongAbilities
} from '@deskthing/types'
import { SettingsStoreClass } from '@shared/stores/settingsStore'
import { AppStoreClass } from '@shared/stores/appStore'
import { PlatformStoreClass, PlatformStoreEvent } from '@shared/stores/platformStore'
import Logger from '@server/utils/logger'
import { MusicStoreClass } from '@shared/stores/musicStore'
import { SongCache, SongCacheEvents } from './songCache'
import { ColorExtractor } from './ColorExtractor'
import { EVO_SYSTEM_AUDIO_ID } from '@shared/constants/evoSystemModules'
import { SystemVolumeService } from './SystemVolumeService'

const normalizeMediaText = (value: string | null | undefined): string => {
  const text =
    value
      ?.normalize('NFKC')
      .replace(/[\u200B-\u200D\u2060\uFEFF]/g, '')
      .replace(/\s+/g, ' ')
      .trim() || ''
  const placeholderKey = text.toLowerCase().replace(/[^a-z]/g, '')
  const isPlaceholder =
    /^(?:nothing|none|unknown|nomedia|notrack|nosong|notitle|noartist|noalbum)+$/.test(
      placeholderKey
    )
  return isPlaceholder ? '' : text
}

/**
 * Core service that manages music playback functionality
 */
export class MusicService implements MusicStoreClass {
  private refreshInterval: NodeJS.Timeout | null = null
  private currentApp: string | null = null
  private songCache: SongCache
  private colorExtractor: ColorExtractor
  private _initialized: boolean = false
  private systemVolume: number | undefined
  private songUpdateSequence = 0
  private systemVolumeService: SystemVolumeService

  public get initialized(): boolean {
    return this._initialized
  }

  constructor(
    private settingsStore: SettingsStoreClass,
    private appStore: AppStoreClass,
    private platformStore: PlatformStoreClass
  ) {
    this.songCache = new SongCache()
    this.colorExtractor = new ColorExtractor()
    this.systemVolumeService = new SystemVolumeService((volume) => {
      void this.publishSystemVolume(volume)
    })
    this.initializeListeners()
  }

  async initialize(): Promise<void> {
    if (this._initialized) return
    this._initialized = true

    await this.appStore.initialize()
    await this.settingsStore.initialize()
    await this.initializeRefreshInterval()
  }

  async clearCache(): Promise<void> {
    this.songUpdateSequence++
    this.songCache.clear()
  }

  async saveToFile(): Promise<void> {
    // No-op as per interface
  }

  async updateRefreshInterval(refreshRate: number): Promise<void> {
    if (this.refreshInterval) {
      clearInterval(this.refreshInterval)
    }

    if (refreshRate < 0) {
      Logger.log(LOGGING_LEVELS.LOG, `Music refresh disabled`)
      return
    }

    if (refreshRate < 5000) {
      Logger.log(LOGGING_LEVELS.WARN, `Refresh interval of ${refreshRate}s may impact performance`)
      if (refreshRate < 1000) {
        Logger.log(
          LOGGING_LEVELS.WARN,
          `Extremely low refresh interval (${refreshRate}s) could cause system issues`
        )
      }
    }

    this.refreshInterval = setInterval(() => {
      this.refreshMusicData()
    }, refreshRate)
  }

  async setAudioSource(source: string): Promise<void> {
    if (!source) {
      Logger.log(LOGGING_LEVELS.ERROR, `Cannot update playback location: empty source provided`)
      return
    }

    Logger.log(LOGGING_LEVELS.LOG, `Setting playback location to ${source}`)
    await this.settingsStore.saveSetting('music_playbackLocation', source)
    this.currentApp = source
    if (source === EVO_SYSTEM_AUDIO_ID) await this.systemVolumeService.stop()
    await this.appStore.reconcileAudioSource()
    await this.clearCache()
    await this.refreshMusicData()
  }

  async handleClientRequest(songData: MusicEventPayloads): Promise<void> {
    // Validate request data
    if (!songData.app || !songData.request || !songData.type) {
      Logger.warn(`Invalid song data received: ${JSON.stringify(songData)}`)
      return
    }

    // Volume is a computer control, independent of the selected music provider.
    // Preserve the existing payload, acceleration and Windows bridge unchanged.
    if (songData.request === AUDIO_REQUESTS.VOLUME) {
      const settings = await this.settingsStore.getSettings()
      if ((settings?.music_playbackLocation || EVO_SYSTEM_AUDIO_ID) !== EVO_SYSTEM_AUDIO_ID) {
        if (process.platform === 'win32') {
          await this.systemVolumeService.handleVolume(songData.payload)
        } else {
          const selectedSource = await this.getPlaybackSource()
          if (selectedSource) {
            await this.appStore.sendDataToApp(selectedSource, {
              ...songData,
              app: 'music' as const
            })
          }
        }
        return
      }
      await this.systemVolumeService.stop()
      if (!this.appStore.get(EVO_SYSTEM_AUDIO_ID)?.running) {
        if (!(await this.appStore.run(EVO_SYSTEM_AUDIO_ID))) return
      }
      await this.appStore.sendDataToApp(EVO_SYSTEM_AUDIO_ID, { ...songData, app: 'music' as const })
      return
    }

    const currentApp = await this.getPlaybackSource()
    if (!currentApp) {
      Logger.warn(`No audio source app available`)
      return
    }

    // Handle legacy app name
    if ((songData.app as string) === 'utility') {
      Logger.warn(`Legacy app name 'utility' used - please migrate to 'music'`, {
        domain: 'music',
        function: 'handleClientRequest'
      })
      songData.app = 'music'
    }

    Logger.debug(`Sending ${songData.type} ${songData.request} to ${currentApp}`, {
      domain: 'music',
      function: 'handleClientRequest'
    })

    const currentSong = this.songCache.getCurrentSong()

    // if (currentApp === 'local') { TODO Native Local Audio
    //   this.mediaStore.handleMusicPayload(songData)
    // } else {
    await this.appStore.sendDataToApp(currentApp, songData)
    // }

    // Handle different audio control requests
    switch (songData.request) {
      case AUDIO_REQUESTS.PLAY:
        // Update cache to resume progress tracking
        this.refreshMusicData()
        break

      case AUDIO_REQUESTS.PAUSE:
        // Update cache to pause progress tracking
        if (currentSong) {
          this.songCache.updateSong({
            ...currentSong!,
            is_playing: false
          })
        } else {
          this.refreshMusicData()
        }
        break

      case AUDIO_REQUESTS.STOP:
        // Clear the cache when stopping
        this.songCache.clear()
        break

      case AUDIO_REQUESTS.SEEK:
        // Update track progress in cache
        if (currentSong && typeof songData.payload === 'number') {
          this.songCache.updateSong({
            ...currentSong!,
            track_progress: songData.payload
          })
        }
        break

      // These requests don't need cache updates, just pass through
      case AUDIO_REQUESTS.NEXT:
      case AUDIO_REQUESTS.PREVIOUS:
      case AUDIO_REQUESTS.REWIND:
      case AUDIO_REQUESTS.FAST_FORWARD:
        this.refreshMusicData()
        break
      case AUDIO_REQUESTS.LIKE:
      case AUDIO_REQUESTS.REPEAT:
      case AUDIO_REQUESTS.SHUFFLE:
      case AUDIO_REQUESTS.REFRESH:
        break
    }
  }

  private async initializeListeners(): Promise<void> {
    // Listen for platform data
    this.platformStore.on(PlatformStoreEvent.DATA_RECEIVED, async (data) => {
      await this.initialize()
      await this.handleDataReceived(data)
    })
    this.platformStore.on(PlatformStoreEvent.CLIENT_CONNECTED, async (client) => {
      await this.initialize()
      const cachedSong = this.songCache.getCurrentSong()
      if (cachedSong) {
        await this.sendMusicToClient(client.clientId)
      }
    })

    // Listen for app messages
    this.appStore.onAppMessage(APP_REQUESTS.SONG, async (appData): Promise<void> => {
      if (!appData || typeof appData !== 'object') {
        Logger.log(LOGGING_LEVELS.ERROR, `Invalid song data received`)
        return
      }

      Logger.debug(`Received song data from ${appData.source}`, {
        domain: 'music',
        function: 'handleMusicMessage'
      })

      const songData = appData.payload
      const source = appData.source
      const playbackSource = await this.getPlaybackSource()
      if (
        source === playbackSource &&
        source === EVO_SYSTEM_AUDIO_ID &&
        typeof songData.volume === 'number' &&
        Number.isFinite(songData.volume)
      ) {
        this.systemVolume = songData.volume
      }

      if (source === playbackSource) {
        await this.handleMusicPayload(songData, source)
      }
    })

    // Listen for settings changes
    this.settingsStore.on('music_playbackLocation', async (data) => {
      if (data && data !== this.currentApp) {
        this.songUpdateSequence++
        Logger.info(`Changing playback source: ${this.currentApp} → ${data}`)
        this.currentApp = data
        await this.clearCache()
        if (data === EVO_SYSTEM_AUDIO_ID) await this.systemVolumeService.stop()
        await this.appStore.reconcileAudioSource()
        await this.refreshMusicData()
      }
    })

    this.settingsStore.on('music_refreshInterval', async (data) => {
      await this.updateRefreshInterval(data)
    })

    // Listen for song end events
    this.songCache.on(SongCacheEvents.SONG_ENDED, () => {
      this.refreshMusicData()
    })

    this.songCache.on(SongCacheEvents.SONG_CHANGED, (data) => {
      this.refreshMusicData(data)
    })
  }

  private async publishSystemVolume(volume: number): Promise<void> {
    if (!Number.isFinite(volume)) return
    this.systemVolume = volume
    const currentSong = this.songCache.getCurrentSong()
    if (
      currentSong &&
      currentSong.volume !== volume &&
      (await this.getPlaybackSource()) &&
      this.songCache.getCurrentSong() === currentSong
    ) {
      this.songCache.updateSong({ ...currentSong, volume })
      const updatedSong = this.songCache.getCurrentSong()
      if (updatedSong) await this.refreshMusicData(updatedSong)
    }
  }

  private handleMusicPayload = async (songData: SongData, source: string): Promise<void> => {
    const updateSequence = ++this.songUpdateSequence
    this.initialize()

    try {
      const songWithVolume =
        songData.version === 2
          ? {
              ...songData,
              abilities: Array.from(new Set([...songData.abilities, SongAbilities.CHANGE_VOLUME]))
            }
          : songData
      const sanitizedSongData: SongData = {
        ...songWithVolume,
        volume: this.systemVolume ?? songData.volume,
        can_change_volume: true,
        track_name: normalizeMediaText(songData.track_name),
        album: normalizeMediaText(songData.album) || null,
        artist: normalizeMediaText(songData.artist) || null,
        playlist: normalizeMediaText(songData.playlist) || null
      }
      let songDataWithColor: SongData = sanitizedSongData

      // Extract color from thumbnail if available
      if (sanitizedSongData.thumbnail) {
        const color = await this.colorExtractor.extractFromImage(sanitizedSongData.thumbnail)
        songDataWithColor = {
          ...sanitizedSongData,
          color: color
        }
      }

      // Cover fetching can outlive a provider switch or a newer song packet.
      // Only the current provider may commit, using the latest native volume.
      const activeSource = await this.getPlaybackSource()
      if (updateSequence !== this.songUpdateSequence || source !== activeSource) return
      songDataWithColor = {
        ...songDataWithColor,
        volume: this.systemVolume ?? songDataWithColor.volume
      }

      // Update cache and broadcast to clients. A changed song was already
      // broadcast by the SONG_CHANGED listener; sending it again would put
      // every update twice on the Car Thing's USB link.
      const alreadyBroadcast = this.songCache.updateSong(songDataWithColor)
      const currentSong = this.songCache.getCurrentSong() // ensures the song is correctly filled with available data

      if (!currentSong) {
        Logger.debug(`No song data available to broadcast`)
        return
      }
      if (alreadyBroadcast) return

      await this.platformStore.broadcastToClients({
        type: DESKTHING_DEVICE.MUSIC,
        app: 'client',
        payload: currentSong
      })

      Logger.log(LOGGING_LEVELS.LOG, `Song data sent to clients`)
    } catch (error) {
      Logger.log(LOGGING_LEVELS.ERROR, `Failed to process song data: ${error}`)
    }
  }

  private handleDataReceived = async (data: {
    client: Client
    data: DeviceToDeskthingData
  }): Promise<void> => {
    if (
      data.data.type === SongEvent.GET &&
      (data.data.request === AUDIO_REQUESTS.SONG || data.data.request === AUDIO_REQUESTS.REFRESH)
    ) {
      if (data.data.payload) {
        await this.refreshMusicData()
        return
      }

      Logger.debug(`Received request for song data from client ${data?.client?.clientId}`)

      const cachedSong = this.songCache.getCurrentSong()
      if (cachedSong) {
        await this.sendMusicToClient(data.client.clientId)
      }
      return
    }

    if (data.data.type === SongEvent.SET) {
      await this.handleClientRequest(data.data)
    }
  }

  public async sendMusicToClient(clientId: string): Promise<void> {
    const currentSong = this.songCache.getCurrentSong()
    if (currentSong) {
      await this.platformStore.sendDataToClient({
        type: DESKTHING_DEVICE.MUSIC,
        app: 'client',
        payload: currentSong,
        clientId
      })
    }
  }

  private async initializeRefreshInterval(): Promise<void> {
    const settings = await this.settingsStore.getSettings()
    if (!settings) return

    this.currentApp = settings.music_playbackLocation || EVO_SYSTEM_AUDIO_ID
    Logger.debug(`Initializing current app to ${this.currentApp}`)

    await this.updateRefreshInterval(settings.music_refreshInterval)
    await this.refreshMusicData()
  }

  private async getPlaybackSource(): Promise<string | null> {
    // Check if music is disabled
    if (this.currentApp === 'disabled') {
      Logger.log(LOGGING_LEVELS.LOG, `Music is disabled`)
      const settings = await this.settingsStore.getSettings()
      if (!settings || settings.music_refreshInterval > 0) {
        await this.settingsStore.saveSetting('music_refreshInterval', -1)
      }
      return null
    }

    if (this.currentApp === 'none') return null

    // Handle empty current app
    if (!this.currentApp) {
      const settings = await this.settingsStore.getSettings()
      const currentApp = settings?.music_playbackLocation

      if (!currentApp) {
        this.currentApp = EVO_SYSTEM_AUDIO_ID
      } else {
        Logger.log(LOGGING_LEVELS.WARN, `Setting playback location to ${currentApp}`)
        this.currentApp = currentApp
      }
    }

    // Verify the app exists and is running
    const app = this.appStore.get(this.currentApp)
    if (!app || app.running === false) {
      Logger.log(LOGGING_LEVELS.ERROR, `App ${this.currentApp} is not found or not running`)
      return null
    }

    return this.currentApp
  }

  private async refreshMusicData(songData?: SongData): Promise<void> {
    if (songData) {
      await this.platformStore.broadcastToClients({
        type: DESKTHING_DEVICE.MUSIC,
        payload: songData,
        app: 'client'
      })
      return
    }

    const currentApp = await this.getPlaybackSource()
    Logger.log(LOGGING_LEVELS.LOG, `Attempting to refresh music data`)

    if (!currentApp) {
      Logger.log(LOGGING_LEVELS.LOG, `No playback source available`)
      return
    }

    try {
      await this.appStore.sendDataToApp(currentApp, {
        type: SongEvent.GET,
        request: AUDIO_REQUESTS.REFRESH,
        app: 'music'
      })
      Logger.log(LOGGING_LEVELS.LOG, `Refreshed music data from ${currentApp}`)
    } catch (error) {
      Logger.log(LOGGING_LEVELS.ERROR, `Music refresh failed: ${error}`)
    }
  }
}
