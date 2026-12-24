import { beforeEach, describe, expect, it, vi } from 'vitest'
import EventEmitter from 'node:events'
import {
  Client,
  ConnectionState,
  DESKTHING_DEVICE,
  DeskThingToDeviceCore,
  PlatformIDs,
  ProviderCapabilities
} from '@deskthing/types'
import { PlatformEvent, PlatformInterface } from '@shared/interfaces/platformInterface'
import { AppStoreClass } from '@shared/stores/appStore'
import { AppDataStoreClass } from '@shared/stores/appDataStore'
import { MappingStoreClass } from '@shared/stores/mappingStore'

const mocks = vi.hoisted(() => ({ getStore: vi.fn() }))
vi.mock('@server/utils/logger', () => ({
  default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }
}))
vi.mock('./storeProvider', () => ({ storeProvider: { getStore: mocks.getStore } }))
vi.mock('@server/stores/platforms/platformMessage', () => ({ handlePlatformMessage: vi.fn() }))
vi.mock('@server/services/apps/appValidator', () => ({ isValidAppSettings: vi.fn() }))
vi.mock('@server/services/events/progressBus', () => ({ progressBus: {} }))
vi.mock('@shared/types', () => ({ ProgressChannel: {} }))

import { PlatformStore } from './platformStore'

const clientId = 'deskthing-fixture'
const settings = { display: { id: 'display', type: 'string', value: 'fixture' } }
const flush = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))

const clientFor = (providerId: PlatformIDs, connected: boolean): Client => {
  const connectionState = connected ? ConnectionState.Connected : ConnectionState.Established
  return {
    clientId,
    connected,
    connectionState,
    primaryProviderId: providerId,
    timestamp: 1,
    identifiers: {
      [providerId]: {
        id: clientId,
        providerId,
        active: true,
        connectionState,
        capabilities:
          providerId === PlatformIDs.WEBSOCKET
            ? [ProviderCapabilities.COMMUNICATE, ProviderCapabilities.PING]
            : [ProviderCapabilities.CONFIGURE, ProviderCapabilities.PING]
      }
    },
    meta: {}
  } as Client
}

const fakePlatform = (id: PlatformIDs) => {
  const sendData = vi.fn(async (_clientId: string, _data: DeskThingToDeviceCore) => true)
  const refreshClient = vi.fn(async () => clientFor(id, false))
  const platform = Object.assign(new EventEmitter(), {
    id,
    name: id,
    identifier: clientFor(id, false).identifiers[id],
    updateClient: vi.fn(),
    isRunning: () => true,
    sendData,
    refreshClient
  }) as unknown as PlatformInterface
  return { platform, sendData, refreshClient }
}

async function setup() {
  const mappingStore = {
    getMapping: vi.fn(async () => undefined),
    getActions: vi.fn(async () => [])
  }
  mocks.getStore.mockImplementation(async (name: string) => {
    if (name === 'mappingStore') return mappingStore
    if (name === 'musicStore') return { sendMusicToClient: vi.fn() }
    throw new Error(`Unexpected store access: ${name}`)
  })
  const store = new PlatformStore(
    {
      getAll: vi.fn(async () => [{ name: 'fixture-app', manifest: { tags: [] } }])
    } as unknown as AppStoreClass,
    { getSettings: vi.fn(async () => settings) } as unknown as AppDataStoreClass,
    mappingStore as unknown as MappingStoreClass
  )
  const adb = fakePlatform(PlatformIDs.ADB)
  const ws = fakePlatform(PlatformIDs.WEBSOCKET)
  await store.registerPlatform(adb.platform)
  await store.registerPlatform(ws.platform)
  const settingsMessages = () =>
    ws.sendData.mock.calls.filter((call) => call[1].type === DESKTHING_DEVICE.GLOBAL_SETTINGS)
  const connectAdb = () =>
    adb.platform.emit(PlatformEvent.CLIENT_CONNECTED, clientFor(PlatformIDs.ADB, false))
  const connectWs = () =>
    ws.platform.emit(PlatformEvent.CLIENT_CONNECTED, clientFor(PlatformIDs.WEBSOCKET, true))
  return { store, adb, ws, settingsMessages, connectAdb, connectWs }
}

describe('PlatformStore communication-session initialization', () => {
  beforeEach(() => vi.clearAllMocks())

  it('sends app settings when an established ADB device gains its first WebSocket session', async () => {
    const fixture = await setup()
    fixture.connectAdb()
    await flush()
    expect(fixture.settingsMessages()).toHaveLength(0)
    fixture.connectWs()
    await flush()
    expect(fixture.settingsMessages()).toHaveLength(1)
    expect(fixture.settingsMessages()[0]).toEqual([
      clientId,
      expect.objectContaining({ payload: { 'fixture-app': settings } })
    ])
  })

  it('initializes a new WebSocket session even if the merged device still says connected', async () => {
    const fixture = await setup()
    fixture.connectAdb()
    fixture.connectWs()
    await flush()
    fixture.connectWs()
    await flush()
    expect(fixture.settingsMessages()).toHaveLength(2)
  })

  it('initializes a reconnect while the prior disconnect awaits an ADB refresh', async () => {
    const fixture = await setup()
    fixture.connectAdb()
    fixture.connectWs()
    await flush()
    let finishRefresh!: (client: Client) => void
    fixture.adb.refreshClient.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishRefresh = resolve
        })
    )
    const disconnect = fixture.store.handleClientDisconnected(clientId, PlatformIDs.WEBSOCKET)
    fixture.connectWs()
    await flush()
    const receivedSettings = fixture.settingsMessages().length
    finishRefresh(clientFor(PlatformIDs.ADB, false))
    await disconnect
    expect(receivedSettings).toBe(2)
  })

  it('does not let a stale disconnect overwrite a reconnected WebSocket client', async () => {
    const fixture = await setup()
    fixture.connectAdb()
    fixture.connectWs()
    await flush()
    let finishRefresh!: (client: Client) => void
    fixture.adb.refreshClient.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishRefresh = resolve
        })
    )
    const disconnect = fixture.store.handleClientDisconnected(clientId, PlatformIDs.WEBSOCKET)
    fixture.connectWs()
    const reconnected = fixture.store.getClientById(clientId)
    finishRefresh(clientFor(PlatformIDs.ADB, false))
    await disconnect
    await flush()
    expect(fixture.store.getClientById(clientId)).toBe(reconnected)
    expect(fixture.store.getClientById(clientId)?.connectionState).toBe(ConnectionState.Connected)
    expect(fixture.store.getClientById(clientId)?.identifiers[PlatformIDs.WEBSOCKET]?.active).toBe(
      true
    )
  })

  it('preserves the newer client update emitted by a refresh during disconnection', async () => {
    const fixture = await setup()
    fixture.connectAdb()
    fixture.connectWs()
    await flush()
    fixture.adb.refreshClient.mockImplementationOnce(async () => {
      fixture.adb.platform.emit(PlatformEvent.CLIENT_UPDATED, {
        ...clientFor(PlatformIDs.ADB, false),
        timestamp: 123
      })
      return clientFor(PlatformIDs.ADB, false)
    })
    await fixture.store.handleClientDisconnected(clientId, PlatformIDs.WEBSOCKET)
    expect(fixture.store.getClientById(clientId)?.timestamp).toBe(123)
    expect(fixture.store.getClientById(clientId)?.connectionState).toBe(ConnectionState.Established)
  })

  it('does not resend initialization for ordinary updates, client lists or ADB-only events', async () => {
    const fixture = await setup()
    fixture.connectAdb()
    fixture.connectWs()
    await flush()
    for (let index = 0; index < 5; index++) {
      fixture.ws.platform.emit(PlatformEvent.CLIENT_UPDATED, clientFor(PlatformIDs.WEBSOCKET, true))
      fixture.ws.platform.emit(PlatformEvent.CLIENT_LIST, [clientFor(PlatformIDs.WEBSOCKET, true)])
      fixture.connectAdb()
    }
    await flush()
    expect(fixture.settingsMessages()).toHaveLength(1)
  })

  it('still downgrades a genuinely disconnected WebSocket client to ADB-established state', async () => {
    const fixture = await setup()
    fixture.connectAdb()
    fixture.connectWs()
    await flush()
    await fixture.store.handleClientDisconnected(clientId, PlatformIDs.WEBSOCKET)
    expect(fixture.store.getClientById(clientId)?.connectionState).toBe(ConnectionState.Established)
    expect(fixture.store.getClientById(clientId)?.connected).toBe(false)
  })
})
