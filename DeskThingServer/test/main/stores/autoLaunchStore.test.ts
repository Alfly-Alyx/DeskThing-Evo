import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SettingsStoreClass } from '../../../src/shared/stores/settingsStore'

const loginSettings = { openAtLogin: false }
const setLoginItemSettings = vi.fn((settings: { openAtLogin: boolean }) => {
  loginSettings.openAtLogin = settings.openAtLogin
})
const getLoginItemSettings = vi.fn(() => ({ ...loginSettings }))

vi.mock('electron', () => ({
  app: {
    getPath: vi.fn(() => 'C:\\DeskThing Evo\\DeskThing Evo.exe'),
    setLoginItemSettings,
    getLoginItemSettings
  }
}))

vi.mock('../../../src/main/utils/logger', () => ({
  default: {
    info: vi.fn(),
    error: vi.fn()
  }
}))

describe('AutoLaunchStore', () => {
  beforeEach(() => {
    loginSettings.openAtLogin = false
    vi.clearAllMocks()
  })

  it('creates one silent Windows login entry when startup is enabled', async () => {
    const listeners = new Map<string, (enabled: boolean) => void>()
    const settingStore = {
      getSetting: vi.fn(async (key: string) =>
        key === 'server_autoStart' || key === 'server_startMinimized' ? true : undefined
      ),
      saveSetting: vi.fn(),
      on: vi.fn((key: string, listener: (enabled: boolean) => void) => {
        listeners.set(key, listener)
      })
    } as unknown as SettingsStoreClass

    const { AutoLaunchStore } = await import('../../../src/main/stores/autoLaunchStore')
    const store = new AutoLaunchStore(settingStore)
    await store.initialize()

    expect(setLoginItemSettings).toHaveBeenCalledWith({
      openAtLogin: true,
      path: 'C:\\DeskThing Evo\\DeskThing Evo.exe',
      args: ['--hidden']
    })
    expect(await store.isEnabled()).toBe(true)
    expect(settingStore.saveSetting).not.toHaveBeenCalled()
    expect(listeners.has('server_autoStart')).toBe(true)
  })

  it('removes the Windows login entry when startup is disabled', async () => {
    loginSettings.openAtLogin = true
    const settingStore = {
      getSetting: vi.fn(async () => false),
      saveSetting: vi.fn(),
      on: vi.fn()
    } as unknown as SettingsStoreClass

    const { AutoLaunchStore } = await import('../../../src/main/stores/autoLaunchStore')
    const store = new AutoLaunchStore(settingStore)
    await store.initialize()

    expect(setLoginItemSettings).toHaveBeenCalledWith({
      openAtLogin: false,
      path: 'C:\\DeskThing Evo\\DeskThing Evo.exe',
      args: ['--hidden']
    })
    expect(await store.isEnabled()).toBe(false)
  })
})
