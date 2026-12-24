import Logger from '@server/utils/logger'
import { storeProvider } from '@server/stores/storeProvider'
import { WebSocketPlatform } from './websocket/wsPlatform'
import { ADBPlatform } from './superbird/adbPlatform'

export async function initializePlatforms(): Promise<void> {
  try {
    const platformStore = await storeProvider.getStore('platformStore')
    const settingsStore = await storeProvider.getStore('settingsStore')
    const devicePort = (await settingsStore.getSetting('device_devicePort')) ?? 8891
    const deviceAddress = (await settingsStore.getSetting('device_address')) ?? '0.0.0.0'
    const autoDetectADB = (await settingsStore.getSetting('adb_autoDetect')) ?? true
    // Phones and tablets on the network: off unless the user turns it on.
    const allowNetwork = (await settingsStore.getSetting('device_allowNetwork')) === true

    // Initialize WebSocket platform
    const wsPlatform = new WebSocketPlatform()
    const adbPlatform = new ADBPlatform()
    await platformStore.registerPlatform(wsPlatform)
    await platformStore.registerPlatform(adbPlatform)

    // Start the ws platform
    await platformStore.startPlatform(wsPlatform.id, {
      port: devicePort,
      address: deviceAddress,
      allowNetwork
    })

    await platformStore.startPlatform(adbPlatform.id, {
      port: devicePort,
      autoDetect: autoDetectADB
    })

    Logger.debug('Platforms initialized successfully', {
      source: 'platformInitializer',
      function: 'initializePlatforms'
    })
  } catch (error) {
    Logger.error('Failed to initialize platforms', {
      source: 'platformInitializer',
      function: 'initializePlatforms',
      error: error instanceof Error ? error : new Error(String(error))
    })
  }
}
