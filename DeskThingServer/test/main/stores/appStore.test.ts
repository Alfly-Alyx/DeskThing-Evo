import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'
import { AppStore } from '@server/stores/appStore'
import { AppProcessStoreClass } from '@shared/stores/appProcessStore'
import { App, AppManifest, APP_REQUESTS, DESKTHING_EVENTS } from '@deskthing/types'
import { app as electronApp } from 'electron'
import { getAppData } from '@server/services/files/appFileService'
import { SYSTEM_MODULE_MAINTENANCE } from '@server/services/evo/systemModuleAccess'
import * as appUtils from '@server/services/apps/appUtils'
import * as evoPackages from '@server/services/evo/evoPackages'
import { assertStagedModuleAccess } from '@server/services/apps/appInstaller'
import Logger from '@server/utils/logger'
import { AuthStoreClass } from '@shared/stores/authStore'
import { ReleaseStoreClass } from '@shared/stores/releaseStore'
import { NotificationStoreClass } from '@shared/stores/notificationStore'
import { SettingsStoreClass } from '@shared/stores/settingsStore'

vi.mock('electron', () => ({
  app: {
    getPath: vi.fn(),
    getAppPath: vi.fn(() => process.cwd()),
    isPackaged: false,
    once: vi.fn()
  }
}))

vi.mock('@server/stores', () => ({
  storeProvider: {
    getInstance: vi.fn(),
    getStore: vi.fn(),
    clearAllCaches: vi.fn(),
    saveAllToFile: vi.fn(),
    initialize: vi.fn()
  }
}))

vi.mock('@server/stores/storeProvider', () => ({
  getInstance: vi.fn(),
  getStore: vi.fn(),
  clearAllCaches: vi.fn(),
  saveAllToFile: vi.fn(),
  initialize: vi.fn()
}))

vi.mock('@server/utils/logger', () => ({
  default: {
    debug: vi.fn(),
    error: vi.fn(),
    warn: vi.fn(),
    log: vi.fn(),
    info: vi.fn()
  }
}))

vi.mock('@server/services/files/appFileService', () => ({
  getAppData: vi.fn().mockResolvedValue({}),
  setAppData: vi.fn(),
  setAppsData: vi.fn()
}))

vi.mock('@server/services/apps/appRunner', () => ({
  loadAndRunEnabledApps: vi.fn()
}))

vi.mock('node:fs/promises', () => ({
  stat: vi.fn()
}))

describe('AppStore', () => {
  let appStore: AppStore
  let mockAppProcessStore: AppProcessStoreClass
  let mockAuthStore: AuthStoreClass
  let mockReleaseStore: ReleaseStoreClass
  let mockNotificationStore: NotificationStoreClass

  beforeEach(() => {
    mockAppProcessStore = {
      initialize: vi.fn(),
      on: vi.fn(),
      postMessage: vi.fn(),
      spawnProcess: vi.fn(),
      terminateProcess: vi.fn(),
      getActiveProcessIds: vi.fn().mockReturnValue(['testApp'])
    } as unknown as AppProcessStoreClass

    mockAuthStore = {
      initialize: vi.fn(),
      on: vi.fn()
    } as unknown as AuthStoreClass

    mockReleaseStore = {
      on: vi.fn()
    } as unknown as ReleaseStoreClass

    mockNotificationStore = {
      on: vi.fn()
    } as unknown as NotificationStoreClass

    appStore = new AppStore(
      mockAppProcessStore,
      mockAuthStore,
      mockReleaseStore,
      mockNotificationStore,
      {
        initialize: vi.fn(),
        on: vi.fn(),
        getSettings: vi.fn().mockResolvedValue({ music_playbackLocation: 'audio' })
      } as unknown as SettingsStoreClass
    )
  })

  afterEach(() => {
    vi.clearAllMocks()
    vi.restoreAllMocks()
  })

  describe('App Management', () => {
    it.each(['stop', 'disable', 'purge'] as const)(
      'rejects user %s of integrated audio before lifecycle effects',
      async (operation) => {
        await expect(appStore[operation]('audio')).rejects.toThrow('composant intégré')
        expect(mockAppProcessStore.postMessage).not.toHaveBeenCalled()
        expect(mockAppProcessStore.terminateProcess).not.toHaveBeenCalled()
      }
    )

    it('rejects a serialized imitation of the maintenance capability', async () => {
      await expect(appStore.stop('audio', Symbol('Evo system module maintenance'))).rejects.toThrow(
        'composant intégré'
      )
    })

    it('blocks lifecycle commands sent through the generic data API', async () => {
      await expect(
        appStore.sendDataToApp('audio', { type: DESKTHING_EVENTS.STOP })
      ).rejects.toThrow('composant intégré')
      await expect(
        appStore.sendDataToApp('audio', { type: DESKTHING_EVENTS.PURGE })
      ).rejects.toThrow('composant intégré')
      expect(mockAppProcessStore.postMessage).not.toHaveBeenCalled()
    })

    it('starts the integrated worker from an old disabled configuration and permits server shutdown', async () => {
      const audio = {
        name: 'audio',
        enabled: false,
        running: false,
        timeStarted: 0,
        prefIndex: 0,
        manifest: {
          id: 'audio',
          version: '0.13.33',
          requires: [],
          tags: [],
          requiredVersions: { server: '', client: '' }
        }
      } as App
      const vinylplayer = { name: 'vinylplayer', manifest: { version: '0.13.14' } } as App
      vi.mocked(getAppData).mockResolvedValueOnce({ audio, vinylplayer })
      vi.mocked(mockAppProcessStore.spawnProcess).mockResolvedValue(true)
      await appStore.initialize()
      expect(mockAppProcessStore.spawnProcess).toHaveBeenCalledWith(
        expect.objectContaining({ name: 'audio' })
      )
      expect(mockAppProcessStore.postMessage).toHaveBeenCalledWith('audio', {
        type: DESKTHING_EVENTS.START
      })
      const shutdown = vi
        .mocked(electronApp.once)
        .mock.calls.find(([event]) => String(event) === 'before-quit')?.[1]
      expect(shutdown).toBeTypeOf('function')
      shutdown?.()
      expect(mockAppProcessStore.postMessage).toHaveBeenCalledWith('audio', {
        type: DESKTHING_EVENTS.STOP
      })
      await expect(appStore.stop('audio', SYSTEM_MODULE_MAINTENANCE)).resolves.toBe(true)
    })

    it('rejects a staged replacement target before running postinstall', async () => {
      const postinstall = vi.spyOn(appStore, 'runPostinstallScript')
      await expect(appStore.runStagedApp({ appId: 'audio', overwrite: true })).rejects.toThrow(
        'composant intégré'
      )
      expect(postinstall).not.toHaveBeenCalled()
    })

    it.each(['audio', 'Audio', 'audio/.', 'x/../audio', 'audio.', 'audio '])(
      'rejects protected staged manifest %s even when another target is supplied',
      async (id) => {
        vi.spyOn(appUtils, 'getAppFilePath').mockReturnValue('unused-staging-path')
        vi.spyOn(appUtils, 'getManifest').mockResolvedValue({ id } as AppManifest)
        const postinstall = vi.spyOn(appStore, 'runPostinstallScript')
        await expect(
          appStore.runStagedApp({ appId: 'other-app', overwrite: true })
        ).rejects.toThrow()
        expect(postinstall).not.toHaveBeenCalled()
        expect(mockAppProcessStore.postMessage).not.toHaveBeenCalled()
      }
    )

    it('allows canonical bundled staging only with the main-process capability', async () => {
      vi.spyOn(appUtils, 'getAppFilePath').mockReturnValue('unused-staging-path')
      vi.spyOn(appUtils, 'getManifest').mockResolvedValue({ id: 'audio' } as AppManifest)
      await expect(
        assertStagedModuleAccess('audio', SYSTEM_MODULE_MAINTENANCE)
      ).resolves.toBeUndefined()
    })

    it('upgrades core audio through the verified bundle path and its maintenance capability', async () => {
      const audio = {
        name: 'audio',
        enabled: false,
        running: false,
        timeStarted: 0,
        prefIndex: 0,
        manifest: {
          id: 'audio',
          version: '0.13.32',
          requires: [],
          tags: [],
          requiredVersions: { server: '', client: '' }
        }
      } as App
      const vinylplayer = { name: 'vinylplayer', manifest: { version: '0.13.14' } } as App
      vi.mocked(getAppData).mockResolvedValueOnce({ audio, vinylplayer })
      const bundledPackage = vi
        .spyOn(evoPackages, 'getBundledEvoPackage')
        .mockReturnValue('verified-audio.zip')
      const addApp = vi.spyOn(appStore, 'addApp').mockResolvedValue({} as never)
      const runStaged = vi.spyOn(appStore, 'runStagedApp').mockResolvedValue()
      await appStore.initialize()
      expect(bundledPackage).toHaveBeenCalledWith(
        evoPackages.EVO_AUDIO_ARCHIVE,
        evoPackages.EVO_AUDIO_SHA256
      )
      expect(addApp).toHaveBeenCalledWith({ filePath: 'verified-audio.zip' })
      expect(runStaged).toHaveBeenCalledWith({
        appId: 'audio',
        overwrite: true,
        run: false,
        authorization: SYSTEM_MODULE_MAINTENANCE
      })
    })

    it('should add new app correctly', () => {
      const testApp: App = {
        name: 'testApp',
        manifest: {
          label: 'Test App',
          version: '1.0.0',
          id: '',
          requires: [],
          tags: [],
          requiredVersions: {
            server: '',
            client: ''
          }
        },
        enabled: false,
        running: false,
        timeStarted: 0,
        prefIndex: 0
      }

      appStore.add(testApp)
      expect(appStore.get('testApp')).toEqual(testApp)
      expect(appStore.getOrder()).toContain('testApp')
    })

    it('should merge existing app data when adding', () => {
      const initialApp: App = {
        name: 'testApp',
        manifest: {
          label: 'Test App',
          version: '1.0.0',
          id: '',
          requires: [],
          tags: [],
          requiredVersions: {
            server: '',
            client: ''
          }
        },
        enabled: true,
        running: false,
        timeStarted: 0,
        prefIndex: 0
      }

      const updatedApp: App = {
        name: 'testApp',
        manifest: {
          label: 'Test App',
          version: '2.0.0',
          id: '',
          requires: [],
          tags: [],
          requiredVersions: {
            server: '',
            client: ''
          }
        },
        enabled: false,
        running: false,
        timeStarted: 0,
        prefIndex: 0
      }

      appStore.add(initialApp)
      appStore.add(updatedApp)

      expect(appStore.get('testApp')).toEqual({
        ...initialApp,
        ...updatedApp
      })
    })

    it('should handle app reordering', () => {
      const apps = ['app1', 'app2', 'app3'].map((name) => ({
        name,
        manifest: {
          label: name,
          version: '1.0.0',
          id: '',
          requires: [],
          tags: [],
          requiredVersions: {
            server: '',
            client: ''
          }
        },
        enabled: false,
        running: false,
        timeStarted: 0,
        prefIndex: 0
      }))

      apps.forEach((app) => appStore.add(app))
      appStore.reorder(['app2', 'app1', 'app3'])

      expect(appStore.getOrder()).toEqual(['app2', 'app1', 'app3'])
    })

    it('should disable running app', async () => {
      const appName = 'testApp'
      appStore.add({
        name: appName,
        manifest: {
          label: 'Test App',
          version: '1.0.0',
          id: '',
          requires: [],
          tags: [],
          requiredVersions: {
            server: '',
            client: ''
          }
        },
        enabled: true,
        running: false,
        timeStarted: 0,
        prefIndex: 0
      })

      await appStore.disable(appName)

      expect(mockAppProcessStore.terminateProcess).toHaveBeenCalledWith(appName)
      expect(appStore.get(appName)?.enabled).toBe(false)
    })

    it('should handle app message subscription', () => {
      const mockListener = vi.fn()
      const mockFilters = { app: 'testApp' }

      const result = appStore.onAppMessage(APP_REQUESTS.TOAPP, mockListener, mockFilters)

      expect(mockAppProcessStore.on).toHaveBeenCalledWith(APP_REQUESTS.TOAPP, expect.any(Function))
      expect(typeof result).toBe('function')
    })
    it('should validate required apps before starting', async () => {
      const app: App = {
        name: 'testApp',
        manifest: {
          label: 'Test App',
          version: '1.0.0',
          id: '',
          requires: ['requiredApp1', 'requiredApp2'],
          tags: [],
          requiredVersions: {
            server: '',
            client: ''
          }
        },
        enabled: true,
        running: false,
        timeStarted: 0,
        prefIndex: 0
      }

      appStore.add(app)
      const result = await appStore.start('testApp')

      expect(result).toBe(false)
      expect(Logger.warn).toHaveBeenCalledWith(
        expect.stringContaining('Missing required apps'),
        expect.any(Object)
      )
    })
  })
})
