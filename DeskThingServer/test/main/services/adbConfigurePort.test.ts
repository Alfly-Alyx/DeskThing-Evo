import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ setManifestJS: vi.fn(), updateManifest: vi.fn() }))
vi.mock('@server/handlers/adbHandler', () => ({ handleAdbCommands: vi.fn(async () => '') }))
vi.mock('@server/services/adbIsolation', () => ({ getIsolatedAdbGeneration: vi.fn() }))
vi.mock('@server/utils/logger', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }
}))
vi.mock('@server/stores/storeProvider', () => ({
  storeProvider: { getStore: async () => ({ getSetting: vi.fn(async () => []), on: vi.fn() }) }
}))
vi.mock('@server/services/events/progressBus', () => ({
  progressBus: { start: vi.fn(), update: vi.fn(), complete: vi.fn(), warn: vi.fn(), error: vi.fn() }
}))
vi.mock('@server/services/client/clientService', () => ({
  getClientManifest: vi.fn(async () => ({
    version: '0.13.33', connectionId: 'local', context: { ip: 'localhost', port: 8891 }
  })),
  setManifestJS: mocks.setManifestJS,
  updateManifest: mocks.updateManifest
}))
vi.mock('@server/services/clients/clientIdentificationService', () => ({
  ClientIdentificationService: {}
}))
vi.mock('@server/services/adb/restartScript', () => ({ restartScript: vi.fn() }))
vi.mock('@server/services/adb/proxyScript', () => ({ proxyScript: vi.fn() }))
vi.mock('electron', () => ({ app: { getPath: vi.fn(() => 'C:/userdata') } }))

import { ADBService } from '../../../src/main/stores/platforms/superbird/adbService'

describe('ADB device configuration', () => {
  beforeEach(() => vi.clearAllMocks())

  it('gives the Car Thing client the port saved in the settings, from the first start', async () => {
    const service = new ADBService()
    vi.spyOn(service, 'openPort').mockResolvedValue(undefined as never)
    vi.spyOn(service as never, 'checkForClient').mockResolvedValue(true as never)
    vi.spyOn(service as never, 'getDeviceManifestVersion').mockResolvedValue('0.0.1' as never)
    vi.spyOn(service as never, 'pushWebApp').mockResolvedValue(undefined as never)
    vi.spyOn(service as never, 'restartChromium').mockResolvedValue(undefined as never)

    await service.configureDevice('desk-A', 9123)

    expect(service.openPort).toHaveBeenCalledWith('desk-A', 9123)
    const sentToDevice = mocks.setManifestJS.mock.calls[0][0]
    expect(sentToDevice.connectionId).toBe('desk-A')
    expect(sentToDevice.context.port).toBe(9123)
    // The locally staged client is restored afterwards, unchanged.
    expect(mocks.setManifestJS.mock.calls[1][0].context.port).toBe(8891)
  })
})
