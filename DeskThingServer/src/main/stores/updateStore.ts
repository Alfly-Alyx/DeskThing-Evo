import { UpdateStoreClass, UpdateStoreEvents } from '@shared/stores/updateStore'
import { CacheableStore, UpdateInfoType, UpdateProgressType } from '@shared/types'
import EventEmitter from 'node:events'
import Logger from '@server/utils/logger'

export class UpdateStore
  extends EventEmitter<UpdateStoreEvents>
  implements CacheableStore, UpdateStoreClass
{
  private _initialized = false
  private _updateStatus: UpdateInfoType | null = null
  private _updateProgress: UpdateProgressType | null = null

  get initialized(): boolean {
    return this._initialized
  }

  constructor() {
    super()

    // Defer initializing for a couple of seconds
    setTimeout(this.initialize, 5000)
  }

  clearCache: () => Promise<void> = async () => {}
  saveToFile: () => Promise<void> = async () => {}

  initialize = async (): Promise<void> => {
    if (this._initialized) return

    Logger.debug('Initializing update store', {
      source: 'UpdateStore',
      function: 'initialize'
    })

    this._initialized = true
    this.setUpdateStatus({
      updateAvailable: false,
      updateDownloaded: false
    })
    Logger.info('DeskThing Evo utilise des mises à jour manuelles vérifiées.', {
      source: 'UpdateStore',
      function: 'initialize'
    })
  }

  checkForUpdates = async (): Promise<string> => {
    this.setUpdateStatus({
      updateAvailable: false,
      updateDownloaded: false
    })
    return 'DeskThing Evo est géré manuellement.'
  }

  startDownload = async (): Promise<void> => {}

  quitAndInstall = (): void => {}

  getUpdateStatus = (): UpdateInfoType | null => {
    return this._updateStatus
  }

  getUpdateProgress = (): UpdateProgressType | null => {
    return this._updateProgress
  }

  setUpdateStatus = (status: UpdateInfoType): void => {
    this._updateStatus = status
    this.emit('update-status', status)
  }

  setUpdateProgress = (progress: UpdateProgressType): void => {
    this._updateProgress = progress
    this.emit('update-progress', progress)
  }
}
