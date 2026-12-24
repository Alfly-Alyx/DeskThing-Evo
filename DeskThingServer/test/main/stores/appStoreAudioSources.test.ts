import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { App, DESKTHING_EVENTS, DeskThingProcessData, TagTypes } from '@deskthing/types'
import { AppStore } from '@server/stores/appStore'
import { AppProcessStoreClass, AppProcessTypes } from '@shared/stores/appProcessStore'
import { SettingsStoreClass } from '@shared/stores/settingsStore'
import { AuthStoreClass } from '@shared/stores/authStore'
import { ReleaseStoreClass } from '@shared/stores/releaseStore'
import { NotificationStoreClass } from '@shared/stores/notificationStore'
import { getAppData } from '@server/services/files/appFileService'

vi.mock('electron', () => ({ app: { once: vi.fn() } }))
vi.mock('@server/utils/logger', () => ({
  default: { debug: vi.fn(), info: vi.fn(), log: vi.fn(), warn: vi.fn(), error: vi.fn() }
}))
vi.mock('@server/services/files/appFileService', () => ({
  getAppData: vi.fn(),
  setAppData: vi.fn(),
  setAppsData: vi.fn(),
  deleteAppPath: vi.fn()
}))
vi.mock('@server/services/apps/appRunner', () => ({ loadAndRunEnabledApps: vi.fn() }))
vi.mock('@server/services/apps/appUtils', () => ({ getIcon: vi.fn() }))
vi.mock('@server/services/apps/appInstaller', () => ({
  assertStagedModuleAccess: vi.fn(),
  executeStagedFile: vi.fn(),
  stageAppFile: vi.fn()
}))
vi.mock('@server/services/apps/appPostinstall', () => ({ runPostInstall: vi.fn() }))
vi.mock('@server/services/apps/appValidator', () => ({ sanitizeAppMeta: vi.fn() }))
vi.mock('@server/services/evo/evoPackages', () => ({
  EVO_AUDIO_ARCHIVE: 'audio-test.zip',
  EVO_AUDIO_SHA256: '',
  EVO_AUDIO_VERSION: '0.13.44',
  EVO_VINYLPLAYER_ARCHIVE: 'vinyl-test.zip',
  EVO_VINYLPLAYER_SHA256: '',
  EVO_VINYLPLAYER_VERSION: '0.13.14',
  getBundledEvoPackage: vi.fn(),
  isEvoVersionReady: vi.fn(() => true)
}))

const sourceIds = ['audio', 'better-local-audio', 'spotify', 'source-with-view']
const appRecord = (name: string, running = false): App =>
  ({
    name,
    running,
    enabled: true,
    timeStarted: 0,
    prefIndex: 0,
    manifest: {
      id: name,
      version: '0.13.44',
      label: name,
      requires: [],
      isAudioSource: sourceIds.includes(name),
      tags: name === 'source-with-view' ? [TagTypes.AUDIO_SOURCE, TagTypes.WEB_APP_ONLY] : [],
      requiredVersions: { server: '>=0.11.13', client: '>=0.11.2' }
    }
  }) as App

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

// The real store runs against lifecycle acknowledgements, not just a mocked
// running flag. No worker, reader, PowerShell bridge or audio device is opened.
class ProcessFixture extends EventEmitter {
  active = new Set<string>()
  running = new Set<string>()
  holdStops = new Set<string>()
  failedTermination = new Set<string>()
  throwingTermination = new Set<string>()
  pendingSpawns = new Map<string, ReturnType<typeof deferred<boolean>>>()
  operations: string[] = []
  maxRunningSources = 0
  initialize = vi.fn(async () => undefined)
  getActiveProcessIds = vi.fn(() => [...this.active])
  spawnProcess = vi.fn(async (app: App) => {
    this.operations.push(`spawn:${app.name}`)
    const pending = this.pendingSpawns.get(app.name)
    if (pending && !(await pending.promise)) return false
    if (this.active.has(app.name)) return false
    this.active.add(app.name)
    this.emit(AppProcessTypes.STARTED, app.name)
    return true
  })
  postMessage = vi.fn(async (name: string, data: DeskThingProcessData) => {
    const type = data.type === 'data' ? data.payload.type : data.type
    if (type === DESKTHING_EVENTS.START) {
      this.operations.push(`start:${name}`)
      this.running.add(name)
      this.maxRunningSources = Math.max(
        this.maxRunningSources,
        [...this.running].filter((id) => sourceIds.includes(id)).length
      )
      this.emit(AppProcessTypes.RUNNING, name)
    } else if (type === DESKTHING_EVENTS.STOP) {
      this.operations.push(`stop:${name}`)
      if (!this.holdStops.has(name)) queueMicrotask(() => this.acknowledgeStop(name))
    }
  })
  terminateProcess = vi.fn(async (name: string) => {
    this.operations.push(`terminate:${name}`)
    if (this.throwingTermination.has(name)) throw new Error('fixture termination failed')
    if (this.failedTermination.has(name)) return false
    this.active.delete(name)
    this.running.delete(name)
    this.emit(AppProcessTypes.EXITED, name)
    return true
  })
  acknowledgeStop(name: string): void {
    this.operations.push(`stopped:${name}`)
    this.running.delete(name)
    this.emit(AppProcessTypes.STOPPED, name)
  }
}

const stores: AppStore[] = []
const fixtures: ProcessFixture[] = []

function fixture(selected: string | undefined = 'audio', initialRunning: string[] = []) {
  let source: string | undefined = selected
  const processStore = new ProcessFixture()
  fixtures.push(processStore)
  initialRunning.forEach((name) => {
    processStore.active.add(name)
    processStore.running.add(name)
  })
  const apps = Object.fromEntries(
    [...sourceIds, 'albumcover', 'clock'].map((name) => [
      name,
      appRecord(name, initialRunning.includes(name))
    ])
  )
  vi.mocked(getAppData).mockResolvedValue(apps)
  const settingListeners = new Map<string, ((value: string) => void | Promise<void>)[]>()
  const settings = {
    initialize: vi.fn(async () => undefined),
    getSetting: vi.fn(async () => source),
    getSettings: vi.fn(async () => ({ music_playbackLocation: source })),
    saveSetting: vi.fn(async () => undefined),
    on: vi.fn((key: string, listener: (value: string) => void | Promise<void>) => {
      settingListeners.set(key, [...(settingListeners.get(key) || []), listener])
      return () => undefined
    })
  }
  const store = new AppStore(
    processStore as unknown as AppProcessStoreClass,
    { initialize: vi.fn(), on: vi.fn() } as unknown as AuthStoreClass,
    { on: vi.fn() } as unknown as ReleaseStoreClass,
    { on: vi.fn() } as unknown as NotificationStoreClass,
    settings as unknown as SettingsStoreClass
  )
  stores.push(store)
  return {
    store,
    processStore,
    settings,
    apps,
    setSelected: (value: string | undefined) => {
      source = value
    },
    async select(value: string) {
      source = value
      return store.reconcileAudioSource()
    },
    async publishSelection(value: string) {
      source = value
      const listeners = settingListeners.get('music_playbackLocation') || []
      expect(listeners.length).toBeGreaterThan(0)
      await Promise.all(listeners.map((fn) => fn(value)))
    }
  }
}

async function flushPromises() {
  for (let step = 0; step < 40; step++) await Promise.resolve()
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers()
})
afterEach(async () => {
  for (const f of fixtures.splice(0)) f.removeAllListeners()
  for (const store of stores.splice(0)) await store.clearCache()
  vi.clearAllTimers()
  vi.useRealTimers()
})

describe('exclusive selected audio source', () => {
  it.each(sourceIds)('starts only the saved source %s at startup', async (selected) => {
    const f = fixture(selected)
    await f.store.initialize()
    expect([...f.processStore.running]).toEqual([selected])
    expect(f.processStore.spawnProcess.mock.calls.map(([app]) => app.name)).toEqual([selected])
    expect(f.settings.saveSetting).not.toHaveBeenCalled()
  })

  it.each([undefined, ''])(
    'uses integrated audio only when the saved choice is absent (%s)',
    async (selected) => {
      const f = fixture(selected)
      f.setSelected(selected)
      await f.store.initialize()
      expect([...f.processStore.running]).toEqual(['audio'])
    }
  )

  it('recognizes integrated audio with an old manifest lacking audio-source flags', async () => {
    const f = fixture('spotify', ['audio'])
    delete f.apps.audio.manifest!.isAudioSource
    f.apps.audio.manifest!.tags = []
    await f.store.initialize()
    expect([...f.processStore.running]).toEqual(['spotify'])
    expect(f.processStore.operations).toContain('terminate:audio')
    expect(await f.select('audio')).toBe(true)
    expect([...f.processStore.running]).toEqual(['audio'])
  })

  it('recognizes a tag-only source even when it also provides a visual app', async () => {
    const f = fixture('source-with-view', ['audio'])
    delete f.apps['source-with-view'].manifest!.isAudioSource
    await f.store.initialize()
    expect([...f.processStore.running]).toEqual(['source-with-view'])
    await f.select('audio')
    expect([...f.processStore.running]).toEqual(['audio'])
    expect(f.processStore.operations).toContain('terminate:source-with-view')
  })

  it('clears stale running flags when the source has no worker', async () => {
    const f = fixture('spotify')
    f.apps.audio.running = true
    f.apps['better-local-audio'].running = true
    await f.store.initialize()
    expect(f.store.get('audio')?.running).toBe(false)
    expect(f.store.get('better-local-audio')?.running).toBe(false)
    expect([...f.processStore.running]).toEqual(['spotify'])
  })

  it('starts the explicitly selected source even when its app-enabled flag was false', async () => {
    const f = fixture('spotify')
    f.apps.spotify.enabled = false
    await f.store.initialize()
    expect([...f.processStore.running]).toEqual(['spotify'])
    expect(f.store.get('spotify')?.enabled).toBe(true)
  })

  it.each(['none', 'disabled', 'missing-source'])(
    'does not silently replace saved choice %s',
    async (selected) => {
      const f = fixture(selected, ['audio', 'better-local-audio'])
      await f.store.initialize()
      expect([...f.processStore.active]).toEqual([])
      expect(f.processStore.spawnProcess).not.toHaveBeenCalled()
      expect(f.settings.saveSetting).not.toHaveBeenCalled()
      expect(f.store.get('audio')?.running).toBe(false)
      expect(f.store.get('better-local-audio')?.running).toBe(false)
    }
  )

  it('stops and terminates A before starting B, then supports returning to A', async () => {
    const f = fixture('audio', ['albumcover', 'clock'])
    await f.store.initialize()
    await f.select('better-local-audio')
    expect(f.processStore.operations.indexOf('terminate:audio')).toBeLessThan(
      f.processStore.operations.indexOf('start:better-local-audio')
    )
    expect(f.store.get('audio')?.running).toBe(false)
    expect(f.store.get('better-local-audio')?.running).toBe(true)
    await f.select('audio')
    expect([...f.processStore.running].sort()).toEqual(['albumcover', 'audio', 'clock'])
    expect(f.processStore.maxRunningSources).toBe(1)
    expect(f.store.get('better-local-audio')?.running).toBe(false)
    expect(f.processStore.terminateProcess).not.toHaveBeenCalledWith('albumcover')
    expect(f.processStore.terminateProcess).not.toHaveBeenCalledWith('clock')
  })

  it('waits for the old source STOPPED acknowledgement before starting another', async () => {
    const f = fixture()
    await f.store.initialize()
    f.processStore.holdStops.add('audio')
    const switching = f.select('spotify')
    await flushPromises()
    expect(f.processStore.operations).toContain('stop:audio')
    expect(f.processStore.operations).not.toContain('start:spotify')
    expect(f.processStore.operations).not.toContain('terminate:audio')
    f.processStore.acknowledgeStop('audio')
    await switching
    expect([...f.processStore.running]).toEqual(['spotify'])
  })

  it('fails closed if STOPPED never arrives', async () => {
    const f = fixture()
    await f.store.initialize()
    f.processStore.holdStops.add('audio')
    const switching = f.select('spotify')
    await flushPromises()
    await vi.advanceTimersByTimeAsync(5_100)
    expect(await switching).toBe(false)
    expect(f.processStore.operations).not.toContain('start:spotify')
    expect(f.processStore.maxRunningSources).toBe(1)
  })

  it('fails closed when worker cleanup returns false and can retry later', async () => {
    const f = fixture()
    await f.store.initialize()
    f.processStore.failedTermination.add('audio')
    expect(await f.select('spotify')).toBe(false)
    expect(f.processStore.active.has('audio')).toBe(true)
    expect(f.processStore.operations).not.toContain('start:spotify')
    f.processStore.failedTermination.clear()
    expect(await f.store.reconcileAudioSource()).toBe(true)
    expect([...f.processStore.running]).toEqual(['spotify'])
  })

  it('keeps the transition queue usable after an unexpected cleanup rejection', async () => {
    const f = fixture()
    await f.store.initialize()
    f.processStore.throwingTermination.add('audio')
    await expect(f.select('spotify')).rejects.toThrow('fixture termination failed')
    expect(f.processStore.active.has('audio')).toBe(true)
    expect(f.processStore.operations).not.toContain('start:spotify')
    f.processStore.throwingTermination.clear()
    expect(await f.store.reconcileAudioSource()).toBe(true)
    expect([...f.processStore.running]).toEqual(['spotify'])
  })

  it('leaves every source stopped when the newly selected worker fails to spawn', async () => {
    const f = fixture()
    await f.store.initialize()
    const spawning = deferred<boolean>()
    f.processStore.pendingSpawns.set('spotify', spawning)
    spawning.resolve(false)
    expect(await f.select('spotify')).toBe(false)
    expect([...f.processStore.running]).toEqual([])
    expect(f.store.get('audio')?.running).toBe(false)
    expect(f.store.get('spotify')?.running).toBe(false)
    expect(f.settings.saveSetting).not.toHaveBeenCalled()
    f.processStore.pendingSpawns.delete('spotify')
    expect(await f.store.reconcileAudioSource()).toBe(true)
    expect([...f.processStore.running]).toEqual(['spotify'])
  })

  it('serializes a new selection while a source is still starting', async () => {
    const f = fixture('none')
    await f.store.initialize()
    const spawning = deferred<boolean>()
    f.processStore.pendingSpawns.set('audio', spawning)
    const first = f.select('audio')
    await flushPromises()
    expect(f.processStore.operations).toContain('spawn:audio')
    const latest = f.select('spotify')
    spawning.resolve(true)
    await Promise.all([first, latest])
    expect([...f.processStore.running]).toEqual(['spotify'])
    expect(f.processStore.maxRunningSources).toBeLessThanOrEqual(1)
    expect(f.store.get('audio')?.running).toBe(false)
  })

  it('honors the latest saved choice when it changes during an outstanding stop', async () => {
    const f = fixture()
    await f.store.initialize()
    f.processStore.holdStops.add('audio')
    const first = f.select('spotify')
    await flushPromises()
    const latest = f.select('better-local-audio')
    f.processStore.acknowledgeStop('audio')
    await Promise.all([first, latest])
    expect([...f.processStore.running]).toEqual(['better-local-audio'])
    expect(f.processStore.maxRunningSources).toBe(1)
  })

  it.each(['enable', 'start', 'run'] as const)(
    'rejects manual %s of an unselected source before spawning it',
    async (method) => {
      const f = fixture()
      await f.store.initialize()
      f.processStore.spawnProcess.mockClear()
      expect(await f.store[method]('better-local-audio')).toBe(false)
      expect(f.processStore.spawnProcess).not.toHaveBeenCalled()
      expect(f.store.get('better-local-audio')?.running).toBe(false)
      expect([...f.processStore.running]).toEqual(['audio'])
    }
  )

  it('blocks the generic START message for an unselected source', async () => {
    const f = fixture()
    await f.store.initialize()
    f.processStore.postMessage.mockClear()
    await f.store.sendDataToApp('spotify', { type: DESKTHING_EVENTS.START })
    expect(f.processStore.postMessage).not.toHaveBeenCalled()
    expect([...f.processStore.running]).toEqual(['audio'])
  })

  it('does not start unselected audio sources through a broadcast START', async () => {
    const f = fixture()
    await f.store.initialize()
    f.processStore.spawnProcess.mockClear()
    await f.store.broadcastToApps({ type: DESKTHING_EVENTS.START })
    await f.store.reconcileAudioSource()
    expect([...f.processStore.running].filter((id) => sourceIds.includes(id))).toEqual(['audio'])
    expect(f.processStore.spawnProcess).not.toHaveBeenCalled()
  })

  it('handles a settings change and keeps the choice after a later restart', async () => {
    const f = fixture()
    await f.store.initialize()
    await f.publishSelection('better-local-audio')
    expect([...f.processStore.running]).toEqual(['better-local-audio'])
    const restarted = fixture('better-local-audio')
    await restarted.store.initialize()
    expect([...restarted.processStore.running]).toEqual(['better-local-audio'])
    expect(restarted.processStore.spawnProcess).not.toHaveBeenCalledWith(
      expect.objectContaining({ name: 'audio' })
    )
  })

  it('keeps integrated audio protected from public stop, disable and purge', async () => {
    const f = fixture('spotify')
    await f.store.initialize()
    for (const operation of ['stop', 'disable', 'purge'] as const) {
      await expect(f.store[operation]('audio')).rejects.toThrow('composant intégré')
    }
    expect(f.store.get('audio')).toBeDefined()
    expect([...f.processStore.running]).toEqual(['spotify'])
  })
})
