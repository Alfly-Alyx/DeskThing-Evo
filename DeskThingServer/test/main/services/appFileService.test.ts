import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { App, AppManifest } from '@deskthing/types'

const memory = vi.hoisted(() => ({
  files: new Map<string, string>(),
  failNextWrite: false,
  userData: 'C:\\deskthing-file-fixture',
  temp: 'C:\\deskthing-file-fixture-temp'
}))

vi.mock('electron', () => ({
  app: { getPath: (name: string) => (name === 'temp' ? memory.temp : memory.userData) }
}))
vi.mock('node:fs', () => ({
  default: {
    promises: {
      readFile: async (name: string) => {
        const data = memory.files.get(name)
        if (data === undefined) throw Object.assign(new Error('missing'), { code: 'ENOENT' })
        return Buffer.from(data)
      },
      access: async (name: string) => {
        if (!memory.files.has(name)) throw Object.assign(new Error('missing'), { code: 'ENOENT' })
      },
      mkdir: async () => undefined,
      writeFile: async (name: string, data: string) => {
        if (memory.failNextWrite) {
          memory.failNextWrite = false
          throw new Error('fixture write failure')
        }
        memory.files.set(name, String(data))
      },
      copyFile: async (source: string, target: string) => {
        const data = memory.files.get(source)
        if (data === undefined) throw new Error('fixture temporary file missing')
        memory.files.set(target, data)
      },
      rm: async (name: string) => {
        memory.files.delete(name)
      }
    }
  }
}))
vi.mock('@server/utils/logger', () => ({
  default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), log: vi.fn() }
}))
vi.mock('@server/utils/errorHandler', () => ({ handleError: String }))
vi.mock('@server/services/apps/appValidator', () => ({
  verifyAppInstanceStructure: vi.fn(),
  sanitizeAppStructure: vi.fn()
}))

// Both AppFileService and the underlying FileOperationQueue are real. Only
// filesystem I/O is replaced, so tests reproduce separate queued reads/writes.
import {
  addAppManifest,
  getAppData,
  purgeAppConfig,
  setAppData,
  setAppsData
} from '@server/services/files/appFileService'

const app = (name: string, running = false): App =>
  ({
    name,
    enabled: true,
    running,
    timeStarted: 0,
    prefIndex: 0,
    manifest: { id: name, version: '0.13.46' }
  }) as App
const appsPath = join(memory.userData, 'apps.json')
const disk = (): Record<string, App> => JSON.parse(memory.files.get(appsPath)!)

beforeEach(() => {
  memory.files.clear()
  memory.failNextWrite = false
  memory.files.set(
    appsPath,
    JSON.stringify({
      audio: app('audio'),
      albumcover: app('albumcover'),
      clock: app('clock')
    })
  )
})

describe('atomic apps.json mutations across concurrently starting apps', () => {
  it('preserves all RUNNING updates when different workers start together', async () => {
    await Promise.all([
      setAppData({ name: 'audio', running: true }),
      setAppData({ name: 'albumcover', running: true }),
      setAppData({ name: 'clock', running: true })
    ])
    expect(Object.values(disk()).map((item) => item.running)).toEqual([true, true, true])
    expect((await getAppData()).audio.running).toBe(true)
  })

  it('preserves a new manifest and a concurrent runtime update for the same app', async () => {
    const manifest = { ...app('audio').manifest, version: '0.13.47' } as AppManifest
    await Promise.all([
      addAppManifest(manifest, 'audio'),
      setAppData({ name: 'audio', running: true })
    ])
    expect(disk().audio.manifest?.version).toBe('0.13.47')
    expect(disk().audio.running).toBe(true)
  })

  it('does not resurrect a removed app when a different worker changes state', async () => {
    await Promise.all([purgeAppConfig('clock'), setAppData({ name: 'audio', running: true })])
    expect(disk().clock).toBeUndefined()
    expect(disk().audio.running).toBe(true)
  })

  it('orders a whole-registry save before following per-app updates', async () => {
    await Promise.all([
      setAppsData([app('audio'), app('albumcover')]),
      setAppData({ name: 'audio', running: true }),
      setAppData({ name: 'albumcover', running: true })
    ])
    expect(Object.keys(disk())).toEqual(['audio', 'albumcover'])
    expect(disk().audio.running).toBe(true)
    expect(disk().albumcover.running).toBe(true)
  })

  it('a later whole-registry save wins in invocation order', async () => {
    await Promise.all([
      setAppData({ name: 'audio', running: true }),
      setAppsData([app('audio'), app('albumcover', true)])
    ])
    expect(Object.keys(disk())).toEqual(['audio', 'albumcover'])
    expect(disk().audio.running).toBe(false)
    expect(disk().albumcover.running).toBe(true)
  })

  it('does not block later changes after a rejected mutation', async () => {
    const failed = expect(purgeAppConfig('absent')).rejects.toThrow('not found')
    const updated = setAppData({ name: 'audio', running: true })
    await Promise.all([failed, updated])
    expect(disk().audio.running).toBe(true)
  })

  it('allows a later save after the existing logged write-failure path', async () => {
    const logging = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      memory.failNextWrite = true
      await setAppData({ name: 'audio', running: true })
      expect(disk().audio.running).toBe(false)
      await setAppData({ name: 'audio', running: true })
      expect(disk().audio.running).toBe(true)
    } finally {
      logging.mockRestore()
    }
  })
})
