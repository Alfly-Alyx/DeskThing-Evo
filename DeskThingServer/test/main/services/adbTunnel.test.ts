import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  command: vi.fn(),
  generation: vi.fn(),
  setting: vi.fn(),
  logger: vi.fn()
}))
vi.mock('@server/handlers/adbHandler', () => ({ handleAdbCommands: mocks.command }))
vi.mock('@server/services/adbIsolation', () => ({ getIsolatedAdbGeneration: mocks.generation }))
vi.mock('@server/utils/logger', () => ({
  default: { info: mocks.logger, warn: mocks.logger, error: mocks.logger, debug: mocks.logger }
}))
vi.mock('@server/stores/storeProvider', () => ({
  storeProvider: { getStore: async () => ({ getSetting: mocks.setting, on: vi.fn() }) }
}))
vi.mock('@server/services/events/progressBus', () => ({ progressBus: {} }))
vi.mock('@server/services/client/clientService', () => ({
  getClientManifest: vi.fn(),
  setManifestJS: vi.fn(),
  updateManifest: vi.fn()
}))
vi.mock('@server/services/clients/clientIdentificationService', () => ({
  ClientIdentificationService: {}
}))
vi.mock('@server/services/adb/restartScript', () => ({ restartScript: vi.fn() }))
vi.mock('@server/services/adb/proxyScript', () => ({ proxyScript: vi.fn() }))
vi.mock('electron', () => ({ app: { getPath: vi.fn() } }))

import { ADBService } from '../../../src/main/stores/platforms/superbird/adbService'
import { ADBPlatform } from '../../../src/main/stores/platforms/superbird/adbPlatform'

const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform')!
const desk = (transportId: number) =>
  `desk-A device product:spotify-car-thing model:Car_Thing transport_id:${transportId}\n`
let inventory: string
let serverGeneration: string
let listenerPresent: boolean

beforeEach(() => {
  vi.clearAllMocks()
  Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
  inventory = desk(1)
  serverGeneration = '100:first-start'
  listenerPresent = true
  mocks.setting.mockResolvedValue([])
  mocks.generation.mockImplementation(() => serverGeneration)
  mocks.command.mockImplementation(async (command: string) => {
    if (command === 'devices -l') return inventory
    if (command.includes('/proc/net/tcp'))
      return listenerPresent ? '0: 0100007F:22BB 00000000:0000 0A' : ''
    return ''
  })
})
afterEach(() => Object.defineProperty(process, 'platform', originalPlatform))

describe('ADB connection generations', () => {
  it('retains generation for a stable transport, but changes it on a replug or server restart', async () => {
    const service = new ADBService()
    expect(service.getConnectionGeneration('desk-A')).toBeUndefined()
    await service.getDevices()
    const first = service.getConnectionGeneration('desk-A')
    await service.getDevices()
    expect(service.getConnectionGeneration('desk-A')).toBe(first)
    inventory = desk(2)
    await service.getDevices()
    const second = service.getConnectionGeneration('desk-A')
    expect(second).not.toBe(first)
    // A new server can reuse transport_id 2 and even a recycled PID.
    serverGeneration = '100:second-start'
    expect(service.getConnectionGeneration('desk-A')).not.toBe(second)
  })
  it('invalidates a disappeared or failed inventory even if transport IDs are reused later', async () => {
    const service = new ADBService()
    await service.getDevices()
    const first = service.getConnectionGeneration('desk-A')
    inventory = ''
    await service.getDevices()
    expect(service.getConnectionGeneration('desk-A')).toBeUndefined()
    inventory = desk(1)
    await service.getDevices()
    const second = service.getConnectionGeneration('desk-A')
    expect(second).not.toBe(first)
    // A failed query is not an empty inventory: it rejects and keeps the
    // transport, whose generation still changes on a replug or a new server.
    mocks.command.mockRejectedValueOnce(new Error('private server unavailable'))
    await expect(service.getDevices()).rejects.toThrow(/private server unavailable/)
    expect(service.getConnectionGeneration('desk-A')).toBe(second)
    await service.getDevices()
    expect(service.getConnectionGeneration('desk-A')).toBe(second)
    serverGeneration = '100:second-start'
    expect(service.getConnectionGeneration('desk-A')).not.toBe(second)
  })
  it('does not cache a phone, offline DeskThing or duplicate serial as a usable connection', async () => {
    const service = new ADBService()
    inventory = `${desk(1)}phone device product:shiba model:Pixel_8 transport_id:2\n`
    expect(await service.getDevices()).toEqual(['desk-A'])
    expect(service.getConnectionGeneration('phone')).toBeUndefined()
    inventory = desk(1).replace(' device ', ' offline ')
    expect(await service.getDevices()).toEqual([])
    inventory = desk(1) + desk(2)
    expect(await service.getDevices()).toEqual([])
    expect(service.getConnectionGeneration('desk-A')).toBeUndefined()
  })
})

// Exercise the actual service and platform together, with only host commands mocked.
const setupPlatform = () =>
  new ADBPlatform() as unknown as {
    adbService: ADBService
    adbPort: number
    ensureReverseTunnel(deviceId: string): Promise<void>
  }
const reverseCommands = () =>
  mocks.command.mock.calls.filter(([command]) => command.includes('reverse '))
const chromiumCommands = () =>
  mocks.command.mock.calls.filter(([command]) => command.includes('restart chromium'))

describe('ADB reverse tunnel recovery', () => {
  it('reasserts a pre-existing listener once, then preserves the stable tunnel and client', async () => {
    const platform = setupPlatform()
    await platform.adbService.getDevices()
    await platform.ensureReverseTunnel('desk-A')
    await platform.ensureReverseTunnel('desk-A')
    expect(reverseCommands().map(([command]) => command)).toEqual([
      '-s desk-A reverse tcp:8891 tcp:8891'
    ])
    expect(chromiumCommands()).toHaveLength(1)
    expect(mocks.command.mock.calls.every(([command]) => !command.includes('reverse --list'))).toBe(
      true
    )
  })
  it('rebinds after a dock/port transport change even while the kernel listener remains', async () => {
    const platform = setupPlatform()
    await platform.adbService.getDevices()
    await platform.ensureReverseTunnel('desk-A')
    inventory = desk(2)
    await platform.adbService.getDevices()
    await platform.ensureReverseTunnel('desk-A')
    await platform.ensureReverseTunnel('desk-A')
    expect(reverseCommands()).toHaveLength(2)
    expect(chromiumCommands()).toHaveLength(2)
  })
  it('rebinds when readiness changes the server generation during listener inspection', async () => {
    const platform = setupPlatform()
    await platform.adbService.getDevices()
    await platform.ensureReverseTunnel('desk-A')
    mocks.command.mockImplementationOnce(async () => {
      serverGeneration = '200:second-start'
      return '0: 0100007F:22BB 00000000:0000 0A'
    })
    await platform.ensureReverseTunnel('desk-A')
    expect(reverseCommands()).toHaveLength(2)
    expect(chromiumCommands()).toHaveLength(2)
  })
  it('repairs a missing listener without a generation change and coalesces concurrent repairs', async () => {
    const platform = setupPlatform()
    await platform.adbService.getDevices()
    await platform.ensureReverseTunnel('desk-A')
    listenerPresent = false
    await Promise.all([
      platform.ensureReverseTunnel('desk-A'),
      platform.ensureReverseTunnel('desk-A')
    ])
    expect(reverseCommands()).toHaveLength(2)
    expect(chromiumCommands()).toHaveLength(2)
  })
  it('does not mark a failed rebind ready and retries on the next pass', async () => {
    const platform = setupPlatform()
    await platform.adbService.getDevices()
    const openPort = vi
      .spyOn(platform.adbService, 'openPort')
      .mockRejectedValueOnce(new Error('transport closed'))
    await expect(platform.ensureReverseTunnel('desk-A')).rejects.toThrow(/transport closed/)
    expect(chromiumCommands()).toHaveLength(0)
    await platform.ensureReverseTunnel('desk-A')
    expect(openPort).toHaveBeenCalledTimes(2)
    expect(chromiumCommands()).toHaveLength(1)
  })
  it('does not reload the DeskThing screen when the listener check itself fails', async () => {
    const platform = setupPlatform()
    await platform.adbService.getDevices()
    await platform.ensureReverseTunnel('desk-A')
    // An unanswered inspection is not proof that the tunnel closed.
    mocks.command.mockImplementation(async (command: string) => {
      if (command === 'devices -l') return inventory
      if (command.includes('/proc/net/tcp')) throw new Error('ADB command timed out after 30000 ms')
      return ''
    })
    for (let pass = 0; pass < 3; pass++) await platform.ensureReverseTunnel('desk-A')
    expect(reverseCommands()).toHaveLength(1)
    expect(chromiumCommands()).toHaveLength(1)
  })
  it('still repairs the first tunnel of a new transport when its listener check fails', async () => {
    const platform = setupPlatform()
    mocks.command.mockImplementation(async (command: string) => {
      if (command === 'devices -l') return inventory
      if (command.includes('/proc/net/tcp')) throw new Error('transport busy')
      return ''
    })
    await platform.adbService.getDevices()
    await platform.ensureReverseTunnel('desk-A')
    expect(reverseCommands()).toHaveLength(1)
    expect(chromiumCommands()).toHaveLength(1)
  })
  it('keeps a DeskThing and its screen through a few unanswered ADB queries', async () => {
    vi.useFakeTimers()
    try {
      const platform = new ADBPlatform() as unknown as {
        adbService: ADBService
        isActive: boolean
        clients: { clientId: string; identifiers: Record<string, { id: string }> }[]
        restartInterval(autoDetect: boolean): void
        on(event: string, listener: (...args: unknown[]) => void): void
        ensureReverseTunnel(deviceId: string): Promise<void>
      }
      const disconnected = vi.fn()
      platform.on('client_disconnected', disconnected)
      await platform.adbService.getDevices()
      await platform.ensureReverseTunnel('desk-A')
      platform.isActive = true
      platform.clients = [{ clientId: 'client-A', identifiers: { adb: { id: 'desk-A' } } }]
      platform.restartInterval(true)

      let answering = false
      mocks.command.mockImplementation(async (command: string) => {
        if (command === 'devices -l') {
          if (!answering) throw new Error('ADB command timed out after 30000 ms')
          return inventory
        }
        if (command.includes('/proc/net/tcp')) return '0: 0100007F:22BB 00000000:0000 0A'
        return ''
      })
      for (let pass = 0; pass < 3; pass++) await vi.advanceTimersByTimeAsync(3000)
      answering = true
      await vi.advanceTimersByTimeAsync(3000)

      expect(platform.clients.map((client) => client.clientId)).toEqual(['client-A'])
      expect(disconnected).not.toHaveBeenCalled()
      expect(chromiumCommands()).toHaveLength(1)
      platform.restartInterval(false)
    } finally {
      vi.useRealTimers()
    }
  })
  it('does not cache success if the server changed during repair', async () => {
    const platform = setupPlatform()
    await platform.adbService.getDevices()
    vi.spyOn(platform.adbService, 'restartChromium').mockImplementationOnce(async () => {
      serverGeneration = '200:second-start'
    })
    await expect(platform.ensureReverseTunnel('desk-A')).rejects.toThrow(/transport changed/)
    await platform.ensureReverseTunnel('desk-A')
    expect(reverseCommands()).toHaveLength(2)
  })
})
