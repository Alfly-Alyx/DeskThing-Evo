import { AutoLaunchStoreClass } from '@shared/stores/autoLaunchStore'
import { app } from 'electron'
import Logger from '../utils/logger'
import { SettingsStoreClass } from '@shared/stores/settingsStore'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

export class AutoLaunchStore implements AutoLaunchStoreClass {
  private _initialized: boolean = false
  public get initialized(): boolean {
    return this._initialized
  }

  constructor(private settingStore: SettingsStoreClass) {}

  private getLoginItemOptions() {
    return {
      path: app.getPath('exe'),
      args: ['--hidden']
    }
  }

  private async removeLegacyWindowsEntries(): Promise<void> {
    if (process.platform !== 'win32' || !app.isPackaged) return

    const runKey = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run'
    const legacyNames = ['DeskThing', 'DeskThing Evo', 'com.deskthing']
    for (const legacyName of legacyNames) {
      try {
        await execFileAsync('reg.exe', ['delete', runKey, '/v', legacyName, '/f'], {
          windowsHide: true
        })
      } catch {
        // Missing legacy entries are expected on clean installations.
      }
    }
  }
  clearCache = async (): Promise<void> => {
    // do nothing
  }
  saveToFile = async (): Promise<void> => {
    // do nothing
  }

  async initialize(): Promise<void> {
    if (this._initialized) return
    this._initialized = true
    await this.initListeners()

    // Keep the Windows login entry in sync on every launch. Previously the
    // entry was only changed when the setting emitted an event, so an enabled
    // option could silently stop working after an update or reinstall.
    const autoStartEnabled = Boolean(await this.settingStore.getSetting('server_autoStart'))
    const silentStartEnabled = Boolean(await this.settingStore.getSetting('server_startMinimized'))
    const combinedStartupEnabled = autoStartEnabled || silentStartEnabled

    if (autoStartEnabled !== combinedStartupEnabled) {
      await this.settingStore.saveSetting('server_autoStart', combinedStartupEnabled)
    }
    if (silentStartEnabled !== combinedStartupEnabled) {
      await this.settingStore.saveSetting('server_startMinimized', combinedStartupEnabled)
    }

    if (combinedStartupEnabled) {
      await this.enable()
    } else {
      await this.disable()
    }
  }

  async initListeners(): Promise<void> {
    this.settingStore.on('server_autoStart', async (enabled) => {
      if (enabled) {
        await this.enable()
      } else {
        await this.disable()
      }
    })
  }

  public async enable(): Promise<void> {
    try {
      const loginItemOptions = this.getLoginItemOptions()
      app.setLoginItemSettings({
        openAtLogin: true,
        ...loginItemOptions
      })
      await this.removeLegacyWindowsEntries()
      if (!app.getLoginItemSettings(loginItemOptions).openAtLogin) {
        throw new Error('Windows startup entry was not created')
      }
      Logger.info('Auto launch enabled in silent mode', {
        source: 'autoLaunchStore',
        function: 'enable'
      })
    } catch (err) {
      Logger.error('Failed to enable auto launching', {
        source: 'autoLaunchStore',
        function: 'enable',
        error: err as Error
      })
    }
  }

  public async disable(): Promise<void> {
    try {
      const loginItemOptions = this.getLoginItemOptions()
      app.setLoginItemSettings({
        openAtLogin: false,
        ...loginItemOptions
      })
      await this.removeLegacyWindowsEntries()
      Logger.info('Auto launch disabled', {
        source: 'autoLaunchStore',
        function: 'disable'
      })
    } catch (err) {
      Logger.error('Failed to disable auto launching', {
        source: 'autoLaunchStore',
        function: 'disable',
        error: err as Error
      })
    }
  }

  public async isEnabled(): Promise<boolean> {
    try {
      return app.getLoginItemSettings(this.getLoginItemOptions()).openAtLogin
    } catch (err) {
      Logger.error('Failed to check auto launch status', {
        source: 'autoLaunchStore',
        function: 'isEnabled',
        error: err as Error
      })
      return false
    }
  }
}
