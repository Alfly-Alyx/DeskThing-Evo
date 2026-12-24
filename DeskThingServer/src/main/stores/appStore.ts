// Types
import {
  AppDataFilters,
  AppProcessTypes,
  AppProcessListener,
  AppProcessStoreClass
} from '@shared/stores/appProcessStore'
import {
  App,
  AppManifest,
  LOGGING_LEVELS,
  APP_REQUESTS,
  DESKTHING_EVENTS,
  DeskThingToAppData
} from '@deskthing/types'
import { StagedAppManifest, CacheableStore, ProgressChannel, AppLatestServer } from '@shared/types'
import {
  AppStoreClass,
  AppStoreListeners,
  AppStoreListenerEvents,
  AppStoreListener,
  stageAppFileType
} from '@shared/stores/appStore'

// Utils
import Logger from '@server/utils/logger'

// Services
import { getIcon } from '@server/services/apps/appUtils'
import {
  assertStagedModuleAccess,
  executeStagedFile,
  stageAppFile
} from '@server/services/apps/appInstaller'
import { loadAndRunEnabledApps } from '@server/services/apps/appRunner'
import { deleteAppPath, setAppData, setAppsData } from '../services/files/appFileService'

// // Validation
import { sanitizeAppMeta } from '@server/services/apps/appValidator'
import { AuthStoreClass } from '@shared/stores/authStore'
import { nextTick } from 'node:process'
import { progressBus } from '@server/services/events/progressBus'
import { runPostInstall } from '@server/services/apps/appPostinstall'
import { handleError } from '@server/utils/errorHandler'
import { ReleaseStoreClass } from '@shared/stores/releaseStore'
import { satisfies } from 'semver'
import { NotificationStoreClass } from '@shared/stores/notificationStore'
import { app as electronApp } from 'electron'
import {
  EVO_SYSTEM_AUDIO_ID,
  isAudioSourceModule,
  isEvoSystemModule
} from '@shared/constants/evoSystemModules'
import { SettingsStoreClass } from '@shared/stores/settingsStore'
import {
  assertSystemModuleAccess,
  SYSTEM_MODULE_MAINTENANCE
} from '@server/services/evo/systemModuleAccess'
import {
  EVO_AUDIO_ARCHIVE,
  EVO_AUDIO_SHA256,
  EVO_AUDIO_VERSION,
  EVO_VINYLPLAYER_ARCHIVE,
  EVO_VINYLPLAYER_SHA256,
  EVO_VINYLPLAYER_VERSION,
  getBundledEvoPackage,
  isEvoVersionReady
} from '@server/services/evo/evoPackages'

export class AppStore implements CacheableStore, AppStoreClass {
  // State
  private apps: Record<string, App> = {}
  private order: string[] = []
  // Utils
  private listeners: AppStoreListeners = {
    apps: [],
    purging: [],
    appUpdate: [],
    appUninstall: [],
    appInstall: []
  }
  private functionTimeouts: Record<string, NodeJS.Timeout> = {}
  private audioSourceTransition: Promise<unknown> = Promise.resolve()

  // Initialization
  private _initialized: boolean = false
  public get initialized(): boolean {
    return this._initialized
  }

  constructor(
    private appProcessStore: AppProcessStoreClass,
    private authStore: AuthStoreClass,
    private releaseStore: ReleaseStoreClass,
    private notificationStore: NotificationStoreClass,
    private settingsStore: SettingsStoreClass
  ) {}

  async initialize(): Promise<void> {
    if (this._initialized) return
    this._initialized = true
    await this.settingsStore.initialize()
    this.appProcessStore.initialize()
    this.authStore.initialize()
    this.initializeListeners()
    await this.loadApps()
    await this.ensureBundledEvoApp(
      EVO_SYSTEM_AUDIO_ID,
      EVO_AUDIO_ARCHIVE,
      EVO_AUDIO_SHA256,
      EVO_AUDIO_VERSION
    )
    await this.ensureBundledEvoApp(
      'vinylplayer',
      EVO_VINYLPLAYER_ARCHIVE,
      EVO_VINYLPLAYER_SHA256,
      EVO_VINYLPLAYER_VERSION
    )

    this.settingsStore.on('music_playbackLocation', async () => {
      await this.reconcileAudioSource()
    })
    await this.reconcileAudioSource()
    electronApp.once('before-quit', () => {
      void this.stop(EVO_SYSTEM_AUDIO_ID, SYSTEM_MODULE_MAINTENANCE)
    })

    nextTick(async () => {
      await loadAndRunEnabledApps()
    })
  }

  private ensureBundledEvoApp = async (
    appId: string,
    archiveFilename: string,
    archiveSha256: string,
    requiredVersion?: string
  ): Promise<void> => {
    const installedApp = this.apps[appId]
    if (
      isEvoSystemModule(appId)
        ? installedApp?.manifest?.version === requiredVersion
        : isEvoVersionReady(installedApp?.manifest?.version, requiredVersion)
    )
      return

    const archivePath = getBundledEvoPackage(archiveFilename, archiveSha256)
    if (!archivePath) {
      Logger.warn(`Le module Evo intégré est absent ou invalide (${archiveFilename}).`, {
        source: 'AppStore',
        function: 'ensureBundledEvoApp',
        domain: appId
      })
      return
    }

    try {
      await this.addApp({ filePath: archivePath })
      await this.runStagedApp({
        overwrite: Boolean(installedApp),
        appId,
        run: false,
        authorization: SYSTEM_MODULE_MAINTENANCE
      })
      Logger.info(`Module local Evo intégré installé : ${appId}.`, {
        source: 'AppStore',
        function: 'ensureBundledEvoApp',
        domain: appId
      })
    } catch (error) {
      Logger.error(`Impossible d'installer le module Evo ${appId} : ${handleError(error)}`, {
        source: 'AppStore',
        function: 'ensureBundledEvoApp',
        domain: appId,
        error: error as Error
      })
    }
  }

  private initializeListeners = (): void => {
    this.appProcessStore.on(AppProcessTypes.STARTED, this.handleProcessStarted.bind(this))
    this.appProcessStore.on(AppProcessTypes.RUNNING, this.handleProcessRunning.bind(this))
    this.appProcessStore.on(AppProcessTypes.STOPPED, this.handleProcessStopped.bind(this))
    this.appProcessStore.on(AppProcessTypes.ERROR, this.handleProcessError.bind(this))
    this.appProcessStore.on(AppProcessTypes.EXITED, this.handleProcessExit.bind(this))

    this.releaseStore.on('app', async (appReleases) => {
      /** Check for updates */
      await this.checkForUpdates(appReleases)
    })

    // App Handling
    this.onAppMessage(APP_REQUESTS.TOAPP, (data) => {
      this.sendDataToApp(data.source, data.payload)
    })

    this.authStore.on('appData', (data) => {
      if (this.apps[data.app]) {
        this.sendDataToApp(data.app, {
          type: DESKTHING_EVENTS.CALLBACK_DATA,
          payload: data.callbackData
        })
      }
    })

    this.notificationStore.on('acknowledged', async (data) => {
      if (this.apps[data.notification.source]) {
        // sends the notification back to the app
        this.sendDataToApp(data.notification.source, {
          type: DESKTHING_EVENTS.MESSAGE,
          request: '',
          payload: data.notification
        })
      }
    })
  }

  private handleProcessStarted(appName: string): void {
    if (this.apps[appName]) {
      this.apps[appName].enabled = true
      this.apps[appName].running = true
      this.apps[appName].timeStarted = Date.now()
      this.saveAppToFile(appName)
    }
  }

  private handleProcessRunning(appName: string): void {
    if (this.apps[appName]) {
      this.apps[appName].running = true
      this.apps[appName].enabled = true
      this.apps[appName].timeStarted = Date.now()
      this.saveAppToFile(appName)
    }
  }

  private handleProcessStopped(appName: string): void {
    if (this.apps[appName]) {
      this.apps[appName].running = false
      this.saveAppToFile(appName)
    }
  }

  // Could be non-fatal
  private handleProcessError(appName: string, error?: string): void {
    Logger.error(`Process error for ${appName}: ${handleError(error)}`, {
      source: 'AppStore',
      function: 'handleProcessError',
      domain: appName
    })
  }

  // Always runs if the process exists
  private handleProcessExit(appName: string, error?: string): void {
    Logger.error(`Process exited for ${appName}: ${handleError(error)}`, {
      source: 'AppStore',
      function: 'handleProcessError',
      domain: appName
    })

    if (this.apps[appName]) {
      this.apps[appName].running = false
      this.saveAppToFile(appName)
    }
  }

  private checkForUpdates = async (appReleases: AppLatestServer[]): Promise<void> => {
    await Promise.all(
      appReleases.map(async (appRelease) => {
        if (isEvoSystemModule(appRelease.id)) return
        // Check if the app exists
        if (this.apps[appRelease.id]) {
          // Check if the app is up to date

          const app = this.apps[appRelease.id]

          const incomingVersion = appRelease.mainRelease.appManifest.version
          const existingVersion = app.manifest?.version

          // Early break if the app already thinks there is an update
          if (app.meta?.updateAvailable && app.meta?.updateAvailableVersion == incomingVersion) {
            Logger.debug(`App ${appRelease.id} already thinks it has an update`, {
              source: 'AppStore',
              function: 'checkForUpdates',
              domain: appRelease.id
            })
            return
          }

          if (satisfies(incomingVersion, `=${existingVersion}`)) {
            // App is up to date
            Logger.debug(`App ${appRelease.id} is up to date on version ${existingVersion}`, {
              source: 'AppStore',
              function: 'checkForUpdates',
              domain: appRelease.id
            })
            return
          }

          // Check if the incoming app is newer than the one installed
          if (satisfies(incomingVersion, `>${existingVersion}`)) {
            // App is newer than the installed version
            Logger.debug(
              `App ${appRelease.id} is newer than the installed version ${existingVersion}`,
              {
                source: 'AppStore',
                function: 'checkForUpdates',
                domain: appRelease.id
              }
            )

            this.notifyListeners('appUpdate', {
              appId: appRelease.id,
              currentVersion: existingVersion || 'unknown',
              newVersion: incomingVersion
            })

            sanitizeAppMeta(app)

            if (!app.meta) {
              return
            }

            app.meta.updateAvailable = true
            app.meta.updateAvailableVersion = incomingVersion

            this.apps[appRelease.id] = app

            await this.saveAppToFile(appRelease.id)
            return
          }

          // Check if the incoming app is older than the one installed
          if (satisfies(incomingVersion, `<${existingVersion}`)) {
            Logger.warn(
              `Somehow got incoming version ${appRelease.mainRelease.appManifest.version} for ${appRelease.id} that is older than the installed version ${this.apps[appRelease.id].manifest?.version}`,
              {
                source: 'AppStore',
                function: 'checkForUpdates',
                domain: appRelease.id
              }
            )
            return
          }
        }
      })
    )
  }

  clearCache = async (): Promise<void> => {
    // Clear any pending timeouts
    Object.values(this.functionTimeouts).forEach((timeout) => {
      clearTimeout(timeout)
    })
    this.functionTimeouts = {}
  }

  /**
   * @implements CacheableStore
   */
  saveToFile = async (): Promise<void> => {
    await this.saveAppsToFile()
    const savePromises = Object.keys(this.apps).map((appName) => this.saveAppToFile(appName))
    await Promise.all(savePromises)
  }

  /**
   * Loads the apps from file
   */
  private async loadApps(): Promise<void> {
    Logger.debug('Loading apps...', { source: 'AppStore', function: 'loadApps' })
    const { getAppData } = await import('../services/files/appFileService')

    const data = await getAppData()

    Object.values(data).map((app) => {
      if (this.apps[app.name]) {
        // Update existing app instance with stored data
        this.apps[app.name] = { ...this.apps[app.name], ...app }
      } else {
        // Create new AppInstance
        this.apps[app.name] = {
          ...app
        }
      }

      // Ensure app is in the order array
      if (!this.order.includes(app.name)) {
        this.order.push(app.name)
      }
    })
  }

  async notifyApps(apps?: App[]): Promise<void> {
    if (!apps) {
      apps = this.getAll()
    }

    // If there is a timeout running
    if (this.functionTimeouts['server-notifyApps']) {
      Logger.debug(`Cancelling previous notifyApps timeout and starting a new one`, {
        source: 'AppStore',
        function: 'notifyApps'
      })

      // Clear the timeout
      clearTimeout(this.functionTimeouts['server-notifyApps'])

      // Start a new one with the current data
      this.functionTimeouts['server-notifyApps'] = setTimeout(async () => {
        await this.notifyListeners('apps', { data: apps })
        delete this.functionTimeouts['server-notifyApps']
      }, 500)
    } else {
      // Start a "hold" so that later timeouts are debounced
      this.functionTimeouts['server-notifyApps'] = setTimeout(() => {
        delete this.functionTimeouts['server-notifyApps'] // Clean up after timeout
      }, 500)

      // Update data immediately
      await this.notifyListeners('apps', { data: apps })
    }
  }

  private notifyListeners = async <K extends keyof AppStoreListenerEvents>(
    event: K,
    payload: AppStoreListenerEvents[K]
  ): Promise<void> => {
    if (this.listeners[event]) {
      await Promise.all(this.listeners[event].map((listener) => listener(payload)))
    }
  }

  /**
   * Subscribe to messages from a specific app or all apps
   * @param type The message type to listen for
   * @param listener The callback function to execute when message is received
   * @returns A function to unsubscribe the listener
   */
  onAppMessage<T extends APP_REQUESTS>(
    type: T,
    listener: AppProcessListener<T>,
    filters?: AppDataFilters<T>
  ): () => void {
    // Create a wrapper for the listener
    const wrappedListener: AppProcessListener<T> = async (data) => {
      Logger.debug(`Received message from ${data.source}: ${data.type}:${data.request}`, {
        source: 'AppStore',
        function: 'onAppMessage'
      })

      Logger.debug(JSON.stringify(data.payload), {
        source: 'AppStore',
        function: 'onAppMessage'
      })

      try {
        if (filters?.request && data.request !== filters.request) return
        if (filters?.app && data.source !== filters.app) return
        await listener(data)
      } catch (error) {
        Logger.error(`Error in app message listener for type ${type}`, {
          error: error as Error,
          source: 'AppStore',
          function: 'onAppMessage'
        })
      }
    }

    // Register with the process store using wrapped listener
    this.appProcessStore.on(type as APP_REQUESTS, wrappedListener)

    return () => this.appProcessStore.off(type as APP_REQUESTS, wrappedListener)
  }

  on<K extends keyof AppStoreListenerEvents>(event: K, listener: AppStoreListener<K>): () => void {
    if (!this.listeners[event]) {
      this.listeners[event] = []
    }
    this.listeners[event].push(listener)
    return () => this.off(event, listener)
  }

  off<K extends keyof AppStoreListenerEvents>(event: K, listener: AppStoreListener<K>): void {
    if (this.listeners[event]) {
      this.listeners[event] = this.listeners[event].filter(
        (l) => l !== listener
      ) as AppStoreListeners[K]
    }
  }

  private async saveAppsToFile(): Promise<void> {
    if (this.functionTimeouts['server-saveApps']) {
      Logger.debug(`Cancelling previous saveApps timeout and starting a new one`, {
        source: 'AppStore',
        function: 'saveAppsToFile'
      })
      clearTimeout(this.functionTimeouts['server-saveApps'])
      this.functionTimeouts['server-saveApps'] = setTimeout(async () => {
        Logger.debug(`Saving apps to file`, {
          source: 'AppStore',
          function: 'saveAppsToFile'
        })
        const apps = this.getAll()
        await setAppsData(apps)
        this.notifyApps(apps)
        delete this.functionTimeouts['server-saveApps']
      }, 500)
    } else {
      this.functionTimeouts['server-saveApps'] = setTimeout(async () => {
        delete this.functionTimeouts['server-saveApps']
      }, 500)
      Logger.debug(`Saving apps to file`, {
        source: 'AppStore',
        function: 'saveAppsToFile'
      })
      const apps = this.getAll()
      await setAppsData(apps)
      this.notifyApps(apps)
    }
  }

  private async saveAppToFile(name: string): Promise<void> {
    const app = this.apps[name]

    // Clear any existing timeout for this app
    if (this.functionTimeouts[name]) {
      Logger.debug(`Cancelling previous ${name} request and starting a new one`, {
        source: 'AppStore',
        domain: name,
        function: 'saveAppToFile'
      })
      clearTimeout(this.functionTimeouts[name])
      this.functionTimeouts[name] = setTimeout(async () => {
        Logger.debug(`Saving ${name} to file and notifying apps listeners`, {
          source: 'AppStore',
          domain: name,
          function: 'saveAppToFile'
        })
        await setAppData(app)
        this.notifyApps()
        delete this.functionTimeouts[name]
      }, 500)
    } else {
      this.functionTimeouts[name] = setTimeout(async () => {
        delete this.functionTimeouts[name]
      }, 500)
      Logger.debug(`Saving ${name} to file and notifying apps listeners`, {
        source: 'AppStore',
        domain: name,
        function: 'saveAppToFile'
      })
      await setAppData(app)
      this.notifyApps()
    }
  }

  add(app: App): void {
    sanitizeAppMeta(app)
    if (this.apps[app.name]) {
      // If the app already exists, merge the new app with the existing one
      this.apps[app.name] = {
        ...this.apps[app.name],
        ...app
      }
    } else {
      // If it's a new app, add it to the apps object
      this.apps[app.name] = app
      // Add the new app name to the order array
      this.order.push(app.name)
    }
    this.saveAppsToFile()
  }
  /**
   * Gets a specific app from the cache
   * @param name The ID of the app
   * @returns
   */
  get(name: string): App | undefined {
    return this.apps[name]
  }

  /**
   * Returns all the apps in the order they should be displayed
   * @description Gets all apps
   * @returns all apps
   */
  getAll(): App[] {
    return this.order.map((name) => this.apps[name])
  }

  /**
   * Gets all of the apps in the system
   * @returns
   * @deprecated - use {@link AppStore.getAll} instead
   */
  getAllBase(): App[] {
    const baseApp = this.order.map((name) => {
      const baseApp = this.apps[name]
      return baseApp
    })
    return baseApp
  }

  async purge(name: string, authorization?: symbol): Promise<boolean> {
    assertSystemModuleAccess(name, authorization)
    if (!(name in this.apps)) {
      return false
    }
    try {
      this.appProcessStore.postMessage(name, { type: 'purge' })
    } catch {
      Logger.info(`It doesn't appear that ${name} was running`)
    }

    await this.notifyListeners('appUninstall', { appId: name })

    await this.notifyListeners('purging', { appName: name })
    // Wait for the app to fully purge
    await new Promise((resolve) => setTimeout(resolve, 3000))

    // Forcibly kill it
    await this.disable(name, authorization)
    await this.remove(name)

    await this.deleteAppFile(name)
    return true
  }

  /**
   * Removes an app from the app store
   * @param name The ID of the app
   * @returns
   */
  private async remove(name: string): Promise<boolean> {
    if (!(name in this.apps)) {
      return false
    }
    delete this.apps[name]
    this.order = this.order.filter((app) => app !== name)
    await this.saveAppsToFile()
    return true
  }

  private async deleteAppFile(name: string): Promise<boolean> {
    try {
      await deleteAppPath(name)
      return true
    } catch (error) {
      Logger.error(`Failed to delete app file ${handleError(error)} `, {
        source: 'AppStore',
        function: 'deleteAppFile',
        domain: name
      })
      return false
    }
  }

  reorder(order: string[]): void {
    // Keep existing items and add any new ones from the provided order
    const newOrder = [...this.order]
    order.forEach((item) => {
      if (!newOrder.includes(item)) {
        newOrder.push(item)
      }
    })
    // Reorder according to new order while keeping items that weren't in the new order
    this.order = order.concat(newOrder.filter((item) => !order.includes(item)))
    // Save new order
    this.saveAppsToFile()
  }

  setItemOrder(name: string, newIndex: number): void {
    const index = this.order.indexOf(name)
    if (index !== -1) {
      this.order.splice(index, 1)
      this.order.splice(newIndex, 0, name)
    }
    this.saveAppsToFile()
  }

  getOrder(): string[] {
    return this.order
  }

  async broadcastToApps(data: DeskThingToAppData): Promise<void> {
    const apps = this.getOrder()
    Logger.debug(
      `Broadcasting to ${apps.length} apps: ${JSON.stringify({ ...data, payload: 'Scrubbed Payload' })}`
    )
    apps.forEach((appId) => {
      if (data.type === DESKTHING_EVENTS.START && this.isAudioSource(appId)) {
        void this.start(appId)
        return
      }
      this.appProcessStore.postMessage(appId, {
        type: 'data',
        payload: data
      })
    })
  }

  async sendDataToApp(name: string, data: DeskThingToAppData): Promise<void> {
    if (data.type === DESKTHING_EVENTS.START && this.isAudioSource(name)) {
      await this.start(name)
      return
    }
    if (data.type === DESKTHING_EVENTS.STOP || data.type === DESKTHING_EVENTS.PURGE) {
      assertSystemModuleAccess(name)
    }
    try {
      Logger.debug(`Sending data to ${name}`, {
        source: 'AppStore',
        function: 'sendDataToApp',
        domain: name
      })
      await this.appProcessStore.postMessage(name, {
        type: 'data',
        payload: data
      })
    } catch (error) {
      Logger.error(`Error sending data to app ${name}: ${error}`, {
        source: 'AppStore',
        function: 'sendDataToApp',
        domain: name
      })
    }
  }

  /**
   * Enables the app so that it will be run on startup
   * @param name The ID of the app
   * @returns
   */
  async enable(name: string): Promise<boolean> {
    if (this.isAudioSource(name)) return this.reconcileAudioSource(name)
    return this.enableProcess(name)
  }

  private async enableProcess(name: string): Promise<boolean> {
    const app = this.apps[name]
    if (!app) {
      return false
    }

    const result = await this.appProcessStore.spawnProcess(app)
    return result
  }

  /**
   * Disabling an app will clear the cache from everything but the files it is stored in.
   * Additionally, a disabled app wont be run on startup
   * @param name THe ID of the app to disable
   * @returns
   */
  async disable(name: string, authorization?: symbol): Promise<boolean> {
    assertSystemModuleAccess(name, authorization)
    if (!(name in this.apps)) {
      return false
    }

    await this.stop(name, authorization)
    this.apps[name].enabled = false
    // Wait for the app to stop
    await new Promise((resolve) => setTimeout(resolve, 500))
    const result = await this.appProcessStore.terminateProcess(name)
    return result
  }

  /**
   * Stopping the app will just try to ask the app to stop
   * @param name The ID of the app
   * @returns
   */
  async stop(name: string, authorization?: symbol): Promise<boolean> {
    assertSystemModuleAccess(name, authorization)
    if (!(name in this.apps)) {
      Logger.warn(`App ${name} was not found`, {
        source: 'AppStore',
        function: 'stop',
        domain: 'SERVER.' + name.toUpperCase()
      })
      return false
    }

    try {
      await this.appProcessStore.postMessage(name, {
        type: DESKTHING_EVENTS.STOP
      })
    } catch {
      Logger.info(`It doesn't appear ${name} was running`)
    }

    return true
  }

  /**
   * Attempts to run the app assuming it has never been run before
   * @param name The ID of the app
   * @returns
   */
  async run(name: string): Promise<boolean> {
    // Early break
    if (!(name in this.apps)) {
      Logger.error(`[run]: App ${name} not found.`, {
        function: 'run',
        source: 'AppStore'
      })
      return false
    }

    return this.start(name)
  }

  // Run when the user clicks on the play button
  async start(name: string): Promise<boolean> {
    if (this.isAudioSource(name)) return this.reconcileAudioSource(name)
    return this.startProcess(name)
  }

  private async startProcess(name: string): Promise<boolean> {
    if (!(name in this.apps)) {
      Logger.warn(`App ${name} was not found`, {
        source: 'AppStore',
        function: 'start',
        domain: 'SERVER.' + name.toUpperCase()
      })
      return false
    }

    if (!this.apps[name].enabled) {
      const result = await this.enableProcess(name)
      if (!result) {
        Logger.warn(`Unable to enable ${name}`, {
          source: 'AppStore',
          function: 'start',
          domain: 'SERVER.' + name.toUpperCase()
        })
        return false
      }
    } else if (!this.appProcessStore.getActiveProcessIds().includes(name)) {
      const result = await this.enableProcess(name)
      if (!result) {
        Logger.warn(`Unable to enable ${name}`, {
          source: 'AppStore',
          function: 'start',
          domain: 'SERVER.' + name.toUpperCase()
        })
        return false
      }
    }

    const manifest = this.apps[name].manifest

    // Check if all required apps are running
    if (manifest?.requires?.length) {
      const validRequirements = manifest.requires.filter((req) => req.trim().length > 0)

      if (validRequirements.length > 0) {
        const missingApps = manifest.requires.filter(
          (requiredApp) =>
            !this.apps[requiredApp] ||
            !this.appProcessStore.getActiveProcessIds().includes(requiredApp)
        )
        if (missingApps.length > 0) {
          Logger.warn(
            `[start(${name})]: Unable to run ${name}! Missing required apps: ${missingApps.join(', ')}`,
            {
              source: 'AppStore',
              domain: 'SERVER.' + name.toUpperCase(),
              function: 'start'
            }
          )
          return false
        }
      }
    }

    Logger.debug(`Sending start command to ${name}`, {
      source: 'AppStore',
      function: 'start',
      domain: 'SERVER.' + name.toUpperCase()
    })

    try {
      await this.appProcessStore.postMessage(name, {
        type: DESKTHING_EVENTS.START
      })
    } catch (error) {
      Logger.error(`Error starting ${name}: ${error}`, {
        source: 'AppStore',
        function: 'start',
        error: error as Error,
        domain: 'SERVER.' + name.toUpperCase()
      })
      return false
    }

    return true
  }

  private isAudioSource(name: string): boolean {
    return (
      isEvoSystemModule(name) || Boolean(this.apps[name] && isAudioSourceModule(this.apps[name]))
    )
  }

  /** Run only the selected source; enabled still records the user's app preference. */
  public reconcileAudioSource(requestedSource?: string): Promise<boolean> {
    const transition = this.audioSourceTransition.then(async () => {
      const settings = await this.settingsStore.getSettings()
      const selected = settings?.music_playbackLocation || EVO_SYSTEM_AUDIO_ID
      if (requestedSource && requestedSource !== selected) return false

      for (const app of Object.values(this.apps)) {
        if (!this.isAudioSource(app.name) || app.name === selected) continue
        if (!(await this.stopAudioSource(app.name))) return false
      }

      if (selected === 'none' || selected === 'disabled') return true
      if (!this.apps[selected] || !this.isAudioSource(selected)) return false
      // The selection may have changed while the previous source was stopping.
      const latest = await this.settingsStore.getSettings()
      if ((latest?.music_playbackLocation || EVO_SYSTEM_AUDIO_ID) !== selected) return false
      if (
        this.appProcessStore.getActiveProcessIds().includes(selected) &&
        this.apps[selected].running
      ) {
        return true
      }
      return this.startProcess(selected)
    })
    this.audioSourceTransition = transition.catch((error) => {
      Logger.error(`Unable to change audio source: ${handleError(error)}`, { source: 'AppStore' })
    })
    return transition
  }

  private async stopAudioSource(name: string): Promise<boolean> {
    if (!this.appProcessStore.getActiveProcessIds().includes(name)) {
      if (this.apps[name].running) {
        this.apps[name].running = false
        await this.saveAppToFile(name)
      }
      return true
    }

    // STOPPED is emitted after the app's stop listeners have released native
    // subscriptions and child bridges. Do not overlap two source workers.
    const stopped = new Promise<boolean>((resolve) => {
      const finish = (success: boolean): void => {
        clearTimeout(timeout)
        this.appProcessStore.off(AppProcessTypes.STOPPED, onStopped)
        resolve(success)
      }
      const onStopped = (appName: string): void => {
        if (appName === name) finish(true)
      }
      const timeout = setTimeout(() => finish(false), 5000)
      this.appProcessStore.on(AppProcessTypes.STOPPED, onStopped)
      void this.stop(name, SYSTEM_MODULE_MAINTENANCE).catch(() => finish(false))
    })
    if (!(await stopped)) {
      Logger.error(
        `Audio source ${name} did not finish stopping; the next source was not started.`,
        {
          source: 'AppStore'
        }
      )
      return false
    }
    if (this.appProcessStore.getActiveProcessIds().includes(name)) {
      if (!(await this.appProcessStore.terminateProcess(name))) return false
    }
    this.apps[name].running = false
    await this.saveAppToFile(name)
    return true
  }

  public runPostinstallScript = async (
    appId?: string,
    authorization?: symbol
  ): Promise<boolean> => {
    try {
      await runPostInstall(appId, authorization)
      return true
    } catch (error) {
      Logger.error('Error running postinstall script', {
        source: 'AppStore',
        function: 'runPostinstallScript',
        error: error as Error
      })
      return false
    }
  }

  /**
   * Runs the currently staged app
   * @returns Promise<void>
   */
  async runStagedApp({
    overwrite,
    appId,
    run = true,
    authorization
  }: {
    overwrite?: boolean
    appId?: string
    run?: boolean
    authorization?: symbol
  }): Promise<void> {
    // Check the extracted manifest as well as the supplied target before any
    // postinstall hook or replacement can run. A renderer cannot supply the
    // server-only maintenance capability used by verified bundled updates.
    await assertStagedModuleAccess(appId, authorization)
    progressBus.startOperation(
      ProgressChannel.ST_APP_INITIALIZE,
      'Running App',
      'Initializing app run',
      [
        {
          channel: ProgressChannel.FN_APP_POSTINSTALL,
          weight: 3
        },
        {
          channel: ProgressChannel.FN_APP_INITIALIZE,
          weight: 7
        }
      ]
    )

    try {
      // Runs the postinstall script
      await this.runPostinstallScript(undefined, authorization)
    } catch (error) {
      progressBus.warn(
        ProgressChannel.ST_APP_INITIALIZE,
        'Error running app',
        'Error while trying to run staged app'
      )
      Logger.error('Error while trying to run staged app', {
        function: 'runStagedApp',
        source: 'AppStore',
        error: error as Error
      })
    }

    try {
      // TODO: Update to use the process
      await executeStagedFile({ overwrite, appId, run, authorization })
      progressBus.complete(ProgressChannel.ST_APP_INITIALIZE, 'Run App', 'App run successfully')
      this.notifyListeners('appInstall', {
        appId: appId || 'unknown'
      })
    } catch (error) {
      progressBus.error(
        ProgressChannel.ST_APP_INITIALIZE,
        'Error running app',
        'Error while trying to run staged app'
      )
      Logger.error('Error while trying to run staged app', {
        function: 'runStagedApp',
        source: 'AppStore',
        error: error as Error
      })
    }
  }

  /**
   * Adds an app to the app store
   * @param filePath The app path (url or local path) to add
   * @throws Will throw an error if the app manifest cannot be found
   * @returns The app manifest that was added
   */
  async addApp({ filePath, releaseMeta }: stageAppFileType): Promise<StagedAppManifest> {
    Logger.log(LOGGING_LEVELS.LOG, `[store.addApp]: Running addApp for ${filePath}`)

    try {
      progressBus.startOperation(
        ProgressChannel.ST_APP_INSTALL,
        'Adding App',
        'Initializing app installation',
        [
          {
            channel: ProgressChannel.FN_APP_INSTALL,
            weight: 8
          }
        ]
      )
      const newAppManifest = await stageAppFile({ filePath, releaseMeta })

      if (!newAppManifest) {
        progressBus.error(
          ProgressChannel.ST_APP_INSTALL,
          'Error staging app',
          'Unable to find the new app manifest'
        )
        throw new Error('Unable to find the new app manifest')
      }

      progressBus.complete(ProgressChannel.ST_APP_INSTALL, 'Add App', 'App added successfully')

      return newAppManifest
    } catch (e) {
      if (e instanceof Error) {
        Logger.error(`[store.addApp]: ${e.message}`)
        progressBus.error(ProgressChannel.ST_APP_INSTALL, 'Error staging app', e.message)
      } else {
        progressBus.error(ProgressChannel.ST_APP_INSTALL, 'Error staging app', handleError(e))
      }

      throw new Error('Unable to find the new app manifest')
    }
  }

  /**
   * Appends a manifest to the app
   * @param manifest
   * @param appName
   */
  async appendManifest(manifest: AppManifest, appName: string): Promise<void> {
    Logger.log(LOGGING_LEVELS.LOG, `Appending manifest to ${appName}`)
    if (this.apps[appName]) {
      this.apps[appName].manifest = manifest
    }
    await this.saveAppToFile(appName)
  }

  /**
   * Fetches the icon.svg from the file system and returns the file:// path for it
   */
  async getIcon(appName: string, icon?: string): Promise<string | null> {
    return await getIcon(appName, icon)
  }
}
