import {
  Client,
  DeskThingToDeviceCore,
  ClientManifest,
  ProviderCapabilities,
  ConnectionState,
  ClientIdentifier,
  PlatformIDs
} from '@deskthing/types'
import {
  PlatformEvents,
  PlatformInterface,
  PlatformStatus,
  PlatformEvent,
  PlatformConnectionOptions
} from '@shared/interfaces/platformInterface'
import EventEmitter from 'node:events'
import { ADBService } from './adbService'
import { storeProvider } from '@server/stores/storeProvider'
import logger from '@server/utils/logger'
import { PlatformIPC } from '@shared/types/ipc/ipcPlatform'
import { app } from 'electron'
import { join } from 'node:path'
import { readFile, writeFile } from 'node:fs/promises'
import { progressBus } from '@server/services/events/progressBus'
import { ProgressChannel, SCRIPT_IDs } from '@shared/types'
import { handleError } from '@server/utils/errorHandler'
import { ClientIdentificationService } from '@server/services/clients/clientIdentificationService'
import { offerUsbIsolationFirmware } from '@server/services/adb/usbIsolationFirmware'

export class ADBPlatform extends EventEmitter<PlatformEvents> implements PlatformInterface {
  private adbService: ADBService
  private isActive: boolean = false
  private startTime: number = 0
  private clients: Client[] = []
  private initialized: boolean = false
  private intervalId: NodeJS.Timeout | null = null
  private intervalBusy: boolean = false
  private refreshDevicesInFlight: Promise<void> | null = null
  private heartbeatIntervalId: NodeJS.Timeout | null = null
  private heartbeatBusy: boolean = false
  private portReadyDevices = new Map<string, string>()
  private tunnelRepairs = new Map<string, Promise<void>>()
  private verifiedClientVersions = new Map<string, string>()
  private clientUpdateTimers = new Map<string, NodeJS.Timeout>()
  private autoUpdateAttempted = new Set<string>()
  private adbPort: number = 8891

  public readonly id: PlatformIDs = PlatformIDs.ADB
  public readonly name: string = 'ADB'

  readonly identifier: Omit<ClientIdentifier, 'id' | 'active'> = {
    providerId: PlatformIDs.ADB,
    capabilities: [ProviderCapabilities.CONFIGURE, ProviderCapabilities.PING],
    connectionState: ConnectionState.Established
  }

  constructor() {
    super()
    this.adbService = new ADBService()
  }

  fetchClients = async (): Promise<Client[]> => {
    this.refreshClients()
    return this.clients
  }

  private getInternalId(clientId: string): string | undefined {
    // Early quick lookup if the client hasn't been changed or taken
    if (this.clients[clientId]) {
      return clientId
    }

    const client = this.clients.find(
      (c) => c.clientId === clientId || c.identifiers[this.id]?.id === clientId
    )
    return client?.identifiers[this.id]?.id
  }

  public handlePlatformEvent = async <T extends PlatformIPC>(data: T): Promise<T['data']> => {
    if (data.platform !== PlatformIDs.ADB) return undefined

    switch (data.type) {
      case 'get':
        switch (data.request) {
          case 'manifest': {
            const manifest = await this.adbService.getDeviceManifest(data.adbId)
            return manifest
          }
          case 'devices': {
            return this.clients
          }
          default:
            break
        }
        break
      case 'set': {
        switch (data.request) {
          case 'manifest': {
            const update = progressBus.start(
              ProgressChannel.PLATFORM_CHANNEL,
              `ADB: Starting ${data.type}:${data.request}`,
              `Handling ${data.request}`
            )
            await this.updateClientManifest(data.manifest)
            update('Completed Successfully', 100)
            break
          }
          case 'supervisor': {
            progressBus.startOperation(
              ProgressChannel.PLATFORM_CHANNEL,
              'Setting Supervisor',
              'Initializing Supervisor Request',
              [
                {
                  channel: ProgressChannel.ST_ADB_SUPERVISOR,
                  weight: 75
                },
                {
                  channel: ProgressChannel.REFRESH_DEVICES,
                  weight: 25
                }
              ]
            )
            await this.adbService.toggleSupervisorService(data.adbId, data.service, data.state)
            progressBus.update(ProgressChannel.PLATFORM_CHANNEL, 'Refreshing Client')
            await this.refreshClient(data.adbId, true)
            progressBus.complete(ProgressChannel.PLATFORM_CHANNEL, 'Completed Successfully')
            return true
          }
          case 'brightness': {
            progressBus.startOperation(
              ProgressChannel.PLATFORM_CHANNEL,
              'Setting Brightness',
              'Initializing Brightness Request',
              [
                {
                  channel: ProgressChannel.ADB,
                  weight: 50
                },
                {
                  channel: ProgressChannel.REFRESH_DEVICES,
                  weight: 50
                }
              ]
            )
            await this.adbService.setBrightness(data.adbId, data.brightness)
            await this.refreshClient(data.adbId, true)
            progressBus.complete(ProgressChannel.PLATFORM_CHANNEL, 'Completed Successfully')
            return true
          }
          default:
            break
        }
        break
      }
      case 'push':
        {
          switch (data.request) {
            case 'staged':
              progressBus.startOperation(
                ProgressChannel.PLATFORM_CHANNEL,
                'Push Staged Client',
                'Initializing push',
                [
                  {
                    channel: ProgressChannel.CONFIGURE_DEVICE,
                    weight: 100
                  }
                ]
              )
              try {
                await this.pushStagedClient(data.adbId, this.adbPort)
                progressBus.complete(ProgressChannel.PLATFORM_CHANNEL, 'Push complete')
              } catch (error) {
                progressBus.error(
                  ProgressChannel.PLATFORM_CHANNEL,
                  'Error pushing staged client',
                  handleError(error),
                  'ADB Error'
                )
              }
              return
            case 'script': {
              progressBus.startOperation(
                ProgressChannel.PLATFORM_CHANNEL,
                'Running Script',
                `Running ${data.scriptId}`,
                [
                  {
                    channel: ProgressChannel.PUSH_SCRIPT,
                    weight: 100
                  }
                ]
              )
              try {
                const result = await this.adbService.runScript(data.scriptId, {
                  deviceId: data.adbId,
                  force: data.force
                })
                progressBus.complete(
                  ProgressChannel.PLATFORM_CHANNEL,
                  `Script complete. Result: ${result}`
                )
                return result
              } catch (error) {
                progressBus.error(
                  ProgressChannel.PLATFORM_CHANNEL,
                  'Error running script',
                  handleError(error),
                  'Script Error'
                )
              }
            }
          }
        }
        break
      case 'refresh': {
        progressBus.startOperation(
          ProgressChannel.PLATFORM_CHANNEL,
          'Refreshing Devices',
          'Initializing refresh',
          [
            {
              channel: ProgressChannel.ST_ADB_REFRESH,
              weight: 100
            }
          ]
        )
        await this.refreshDevices()
        const clients = await this.getClients()
        progressBus.complete(ProgressChannel.PLATFORM_CHANNEL, 'Refresh complete')
        return clients
      }
      case 'run': {
        progressBus.startOperation(
          ProgressChannel.PLATFORM_CHANNEL,
          'Running ADB command',
          `Running ${data.command}`,
          [
            {
              channel: ProgressChannel.ADB,
              weight: 100
            }
          ]
        )

        const response = await this.adbService.sendCommand(data.command, data.adbId)

        progressBus.complete(
          ProgressChannel.PLATFORM_CHANNEL,
          `Got response ${response.substring(0, 15)}...`,
          'Successfully Ran Command'
        )
        return response
      }

      case 'configure': {
        progressBus.startOperation(
          ProgressChannel.PLATFORM_CHANNEL,
          `Configuring Device`,
          `Configuring ${data.adbId || 'unknown device'}`,
          [
            {
              channel: ProgressChannel.CONFIGURE_DEVICE,
              weight: 75
            },
            {
              channel: ProgressChannel.PUSH_SCRIPT,
              weight: 25
            }
          ]
        )

        try {
          await this.adbService.runScript(SCRIPT_IDs.RESTART, {
            deviceId: data.adbId,
            reboot: false
          })
          await this.adbService.configureDevice(data.adbId, this.adbPort)

          progressBus.complete(ProgressChannel.PLATFORM_CHANNEL, 'Completed Operation')
          return true
        } catch (error) {
          progressBus.error(
            ProgressChannel.PLATFORM_CHANNEL,
            'Error configuring device',
            handleError(error)
          )
          return false
        }
      }
    }

    return undefined
  }

  private async updateClientManifest(manifest: Partial<ClientManifest>): Promise<void> {
    const userDataPath = app.getPath('userData')
    const manifestPath = join(userDataPath, 'webapp', 'manifest.json')

    try {
      const existingManifest = await readFile(manifestPath, 'utf8')
      const parsedManifest = JSON.parse(existingManifest)
      const updatedManifest = { ...parsedManifest, ...manifest }
      await writeFile(manifestPath, JSON.stringify(updatedManifest), 'utf8')
    } catch (error) {
      logger.error('Error updating client manifest:', {
        function: 'updateClientManifest',
        source: 'adbPlatform',
        error: error as Error
      })
    }
  }

  async start(options: PlatformConnectionOptions): Promise<void> {
    if (this.isActive) return
    this.adbPort = options.port ?? this.adbPort
    this.isActive = true
    this.startTime = Date.now()

    if (!this.initialized) {
      await this.initialize()
    }

    const autoDetect = options.autoDetect !== false
    this.restartInterval(autoDetect)
    this.restartHeartbeat(autoDetect)

    if (autoDetect) {
      await this.refreshDevices()
    }
  }

  private async initialize(): Promise<void> {
    if (this.initialized) return
    this.initialized = true
    const settingStore = await storeProvider.getStore('settingsStore')

    settingStore.on('adb_autoDetect', (autoDetect) => {
      const enabled = autoDetect !== false
      this.restartInterval(enabled)
      this.restartHeartbeat(enabled)
    })
  }

  private restartHeartbeat(enabled: boolean): void {
    if (this.heartbeatIntervalId) clearInterval(this.heartbeatIntervalId)
    this.heartbeatIntervalId = null

    if (!enabled) return

    const updateHeartbeat = async (): Promise<void> => {
      if (this.heartbeatBusy || !this.isActive) return
      this.heartbeatBusy = true
      try {
        const devices = await this.adbService.getDevices()
        const heartbeat = Date.now()
        for (const deviceId of devices) {
          try {
            await this.adbService.sendCommandImmediate(
              `shell "echo ${heartbeat} > /var/run/deskthing_host_heartbeat"`,
              deviceId
            )
          } catch (error) {
            logger.debug(`Unable to update USB heartbeat for ${deviceId}: ${handleError(error)}`, {
              domain: 'adbPlatform',
              function: 'restartHeartbeat'
            })
          }
        }
      } catch (error) {
        logger.debug(`Unable to list devices for USB heartbeat: ${handleError(error)}`, {
          domain: 'adbPlatform',
          function: 'restartHeartbeat'
        })
      } finally {
        this.heartbeatBusy = false
      }
    }

    void updateHeartbeat()
    this.heartbeatIntervalId = setInterval(() => void updateHeartbeat(), 5_000)
  }

  private restartInterval(autoDetect?: boolean): void {
    if (this.intervalId) {
      clearInterval(this.intervalId)
    }

    logger.debug(`Auto detect is ${autoDetect}`, {
      domain: 'adbPlatform',
      function: 'restartInterval'
    })

    if (!autoDetect) {
      this.intervalId = null
      return
    }

    this.intervalId = setInterval(async () => {
      if (this.intervalBusy || !this.isActive) return
      this.intervalBusy = true
      try {
        const devices = await this.adbService.getDevices()
        logger.debug(`Autodetected Devices: ${devices}`, {
          domain: 'adbPlatform',
          function: 'restartInterval'
        })

        const knownDevices = new Set(
          this.clients
            .map((client) => client.identifiers[this.id]?.id)
            .filter((deviceId): deviceId is string => Boolean(deviceId))
        )
        const deviceSetChanged =
          devices.some((deviceId) => !knownDevices.has(deviceId)) ||
          [...knownDevices].some((deviceId) => !devices.includes(deviceId))

        for (const deviceId of devices) {
          try {
            await this.ensureReverseTunnel(deviceId)
          } catch (error) {
            this.portReadyDevices.delete(deviceId)
            logger.debug(
              `Unable to repair ADB reverse tunnel for ${deviceId}: ${handleError(error)}`,
              {
                domain: 'adbPlatform',
                function: 'restartInterval'
              }
            )
          }
        }
        this.forgetDisconnectedDevices(devices)

        if (deviceSetChanged) await this.refreshDevices()
      } catch (error) {
        // ADB did not answer: the DeskThings' state is unknown, not "unplugged".
        // Keep them, and their verified tunnels, until ADB answers again.
        logger.debug(`ADB did not answer; keeping known DeskThings: ${handleError(error)}`, {
          domain: 'adbPlatform',
          function: 'restartInterval'
        })
      } finally {
        this.intervalBusy = false
      }
    }, 3000)
  }

  private async refreshDevices(): Promise<void> {
    const activeRefresh = this.refreshDevicesInFlight
    if (activeRefresh) {
      await activeRefresh
      return
    }

    const refresh = this.performRefreshDevices()
    this.refreshDevicesInFlight = refresh
    try {
      await refresh
    } finally {
      if (this.refreshDevicesInFlight === refresh) {
        this.refreshDevicesInFlight = null
      }
    }
  }

  private async ensureReverseTunnel(deviceId: string): Promise<void> {
    const pending = this.tunnelRepairs.get(deviceId)
    if (pending) return pending
    const repair = this.repairReverseTunnel(deviceId)
    this.tunnelRepairs.set(deviceId, repair)
    try {
      await repair
    } finally {
      if (this.tunnelRepairs.get(deviceId) === repair) this.tunnelRepairs.delete(deviceId)
    }
  }

  private async repairReverseTunnel(deviceId: string): Promise<void> {
    const tunnelReady = await this.adbService.isReversePortOpen(deviceId, this.adbPort)
    // Inspect after the command: its readiness check may have started a new server.
    const generation = this.adbService.getConnectionGeneration(deviceId)
    if (!generation) throw new Error(`ADB transport generation is unavailable for ${deviceId}`)
    const readyKey = JSON.stringify([this.adbPort, generation])
    // A failed inspection proves nothing: keep a tunnel already verified for
    // this generation instead of reloading the DeskThing screen every pass.
    if (this.portReadyDevices.get(deviceId) === readyKey && tunnelReady !== false) return

    this.portReadyDevices.delete(deviceId)
    // A listener left by the old transport does not prove its host mapping works.
    // Reassert once per transport/server/port generation, without reverse --list.
    await this.adbService.openPort(deviceId, this.adbPort)

    // Chromium can retain a failed localhost socket. Reload the client only;
    // this is not a hardware reboot or an adbd restart.
    await this.adbService.restartChromium(deviceId)
    if (generation !== this.adbService.getConnectionGeneration(deviceId))
      throw new Error(`ADB transport changed while repairing the tunnel for ${deviceId}`)
    this.portReadyDevices.set(deviceId, readyKey)
  }

  private forgetDisconnectedDevices(devices: string[]): void {
    for (const deviceId of this.portReadyDevices.keys()) {
      if (devices.includes(deviceId)) continue

      this.portReadyDevices.delete(deviceId)
      this.verifiedClientVersions.delete(deviceId)
      this.autoUpdateAttempted.delete(deviceId)

      const timer = this.clientUpdateTimers.get(deviceId)
      if (timer) clearTimeout(timer)
      this.clientUpdateTimers.delete(deviceId)
    }
  }

  private async performRefreshDevices(): Promise<void> {
    try {
      progressBus.startOperation(
        ProgressChannel.ST_ADB_REFRESH,
        'Refreshing Devices',
        'Initializing refresh',
        [
          {
            channel: ProgressChannel.REFRESH_DEVICES,
            weight: 75
          },
          {
            channel: ProgressChannel.BLANK,
            weight: 25
          }
        ]
      )
      const update = progressBus.start(ProgressChannel.BLANK, 'Refresh Devices', 'getting devices')

      const adbDevices = await this.adbService.getDevices()
      update(`Found ${adbDevices.length} devices`, 30)

      update('Cleaning up old devices', 60)

      // Mark clients not found in ADB as disconnected
      this.clients.forEach((client) => {
        if (!adbDevices.includes(client.identifiers[this.id]?.id || '')) {
          this.emit(PlatformEvent.CLIENT_DISCONNECTED, client)
        }
      })

      // Recreate the reverse tunnel for every detected DeskThing. A device
      // that was already plugged in before the desktop app started can retain
      // a stale tunnel owned by the previous ADB server.
      for (const adbId of adbDevices) {
        logger.debug(`Opening port for ${adbId}`)
        await this.ensureReverseTunnel(adbId)
      }
      this.forgetDisconnectedDevices(adbDevices)

      const progressMultiplier = 1 / adbDevices.length

      for (const adbDevice of adbDevices) {
        await this.refreshClient(adbDevice, false, false, progressMultiplier)
      }

      // ensure the local list of clients is up to date
      this.clients = this.clients.filter((client) => {
        return adbDevices.find((adb) => adb === client.identifiers[this.id]?.id)
      })

      this.scheduleOutdatedDeviceClientUpdates(adbDevices)

      this.emit(PlatformEvent.CLIENT_LIST, this.clients)
      progressBus.complete(ProgressChannel.ST_ADB_REFRESH, 'Refresh complete')
      // First-time USB preparation is opt-in and independent of connection
      // recovery. Never hold the regular refresh loop while its dialog is open.
      for (const adbDevice of adbDevices) {
        void offerUsbIsolationFirmware(this.adbService, adbDevice, () => this.isActive)
      }
    } catch (error) {
      progressBus.error(ProgressChannel.ST_ADB_REFRESH, 'Refresh failed', 'Refresh failed')
      logger.error(`Failed to refresh devices`, {
        error: error as Error,
        function: 'refreshDevices',
        source: 'adbPlatform'
      })
    }
  }

  private scheduleOutdatedDeviceClientUpdates(deviceIds: string[]): void {
    for (const deviceId of deviceIds) {
      if (this.autoUpdateAttempted.has(deviceId) || this.clientUpdateTimers.has(deviceId)) continue

      // Let USB enumeration and the reverse tunnel settle before a large transfer.
      const timer = setTimeout(async () => {
        this.clientUpdateTimers.delete(deviceId)
        if (!this.isActive) return

        let devices: string[]
        try {
          devices = await this.adbService.getDevices()
        } catch {
          return
        }
        if (!devices.includes(deviceId)) return

        this.autoUpdateAttempted.add(deviceId)
        await this.updateOutdatedDeviceClients(new Set([deviceId]))
      }, 30_000)

      this.clientUpdateTimers.set(deviceId, timer)
    }
  }

  private async updateOutdatedDeviceClients(deviceIds?: Set<string>): Promise<void> {
    const clientStore = await storeProvider.getStore('clientStore')
    const localClient = await clientStore.getClient()
    if (!localClient?.version) return

    for (const client of this.clients) {
      const adbId = client.identifiers[this.id]?.id
      if (!adbId) continue
      if (deviceIds && !deviceIds.has(adbId)) continue

      try {
        const needsVersionUpdate = client.manifest?.version !== localClient.version
        const alreadyVerified =
          !needsVersionUpdate && this.verifiedClientVersions.get(adbId) === localClient.version
        const isHealthy = alreadyVerified
          ? true
          : await this.adbService.isDeviceClientHealthy(adbId)

        if (!needsVersionUpdate && isHealthy) {
          this.verifiedClientVersions.set(adbId, localClient.version)
          continue
        }

        logger.info(
          isHealthy
            ? `Updating DeskThing client ${adbId} from ${client.manifest?.version || 'unknown'} to ${localClient.version}`
            : `Repairing incomplete DeskThing client ${adbId} (${client.manifest?.version || 'unknown'})`,
          { function: 'updateOutdatedDeviceClients', source: 'adbPlatform' }
        )
        await this.adbService.configureDevice(adbId, this.adbPort, !isHealthy)
        client.manifest = (await this.adbService.getDeviceManifest(adbId)) || undefined
        this.verifiedClientVersions.set(adbId, localClient.version)
      } catch (error) {
        logger.warn(`Failed to update DeskThing client ${adbId}`, {
          error: error as Error,
          function: 'updateOutdatedDeviceClients',
          source: 'adbPlatform'
        })
      }
    }
  }

  async refreshClient(
    adbId: string,
    forceRefresh = false,
    notify = true,
    progressMultiplier = 1
  ): Promise<Client | undefined> {
    const existingClient = this.clients.find((client) => client.identifiers[this.id]?.id === adbId)

    progressBus.start(ProgressChannel.REFRESH_DEVICES, `Refreshing ${adbId}`, `Refreshing ${adbId}`)

    let totalProgress = 0
    const update = (message: string, progress: number): void => {
      const progressDelta = progress - totalProgress
      const updatedProgress = progressDelta * progressMultiplier
      totalProgress = progress
      progressBus.incrementProgress(ProgressChannel.REFRESH_DEVICES, message, updatedProgress)
    }

    try {
      update('Getting device version', 25)
      const deviceVersion = await this.adbService.getDeviceVersion(adbId)
      update('Getting device usid', 35)
      const usid = await this.adbService.getDeviceUSID(adbId)
      update('Getting device macBt', 45)
      const macBt = await this.adbService.getDeviceMacBT(adbId)
      update('Getting device brightness', 55)
      const brightness = await this.adbService.getDeviceBrightness(adbId)
      update('Getting device services', 65)
      const services = await this.adbService.getSupervisorStatus(adbId)

      const transformedServices: Record<string, boolean> = Object.entries(services).reduce(
        (acc, [key, val]) => {
          return {
            ...acc,
            [key]: val === 'RUNNING'
          }
        },
        {}
      )

      if (existingClient && !forceRefresh) {
        // Updates the existing client
        const updates: Client = {
          ...existingClient,
          connected: false,
          connectionState: ConnectionState.Established,
          timestamp: Date.now(),
          meta: {
            [this.id]: {
              adbId: adbId,
              device_version: deviceVersion,
              usid,
              offline: false,
              brightness: brightness,
              mac_bt: macBt,
              services: transformedServices
            }
          },
          identifiers: {
            [this.id]: {
              id: adbId,
              active: true,
              providerId: this.id,
              capabilities: this.identifier.capabilities,
              connectionState: ConnectionState.Established
            }
          }
        }

        if (!existingClient.manifest) {
          try {
            update(`Getting manifest for ${adbId}`, 70)
            const manifest = await this.adbService.getDeviceManifest(adbId)

            updates.manifest = manifest || undefined
          } catch (error) {
            logger.warn(`Failed to get manifest for device ${adbId}`, {
              error: error as Error,
              function: 'refreshDevices',
              source: 'adbPlatform'
            })
            // Continue without manifest updates if device is unreachable
          }
        }

        // This will eventually update this platform for the global client changes to take affect
        if (notify) {
          this.emit(PlatformEvent.CLIENT_UPDATED, updates)
        }
        update(`Finished updating ${adbId}`, 100)
        return updates
      } else {
        // first remove the client if it exists (i.e. if it is a forced refresh)
        this.clients = this.clients.filter((client) => client.identifiers[this.id]?.id !== adbId)
        const newClient: Client = {
          clientId: adbId,
          connectionState: ConnectionState.Established, // not actually connected
          identifiers: {
            [this.id]: {
              id: adbId,
              active: true,
              providerId: this.id,
              capabilities: this.identifier.capabilities,
              connectionState: ConnectionState.Established
            }
          },
          meta: {
            [this.id]: {
              adbId: adbId,
              device_version: deviceVersion,
              usid,
              offline: false,
              brightness: brightness,
              mac_bt: macBt,
              services: transformedServices
            }
          },
          connected: false,
          timestamp: Date.now()
        }

        try {
          update(`Getting manifest for ${adbId}`, 70)
          const manifest = await this.adbService.getDeviceManifest(adbId)

          if (manifest) {
            newClient.manifest = manifest
          }
        } catch (error) {
          update(`Failed to get manifest for device ${adbId}`, 70)
          logger.warn(`Failed to get manifest for device ${adbId}`, {
            error: error as Error,
            function: 'refreshDevices',
            source: 'adbPlatform'
          })
        }

        this.clients.push(newClient)
        if (notify) {
          this.emit(PlatformEvent.CLIENT_CONNECTED, newClient)
        }
        update(`Finished updating ${adbId}`, 100)
        return newClient
      }
    } catch (error) {
      logger.error(`Error refreshing devices: ${error}`, {
        function: 'refreshDevices',
        source: 'adbPlatform'
      })
      update(`Error updating ${adbId}. ${handleError(error)}`, 100)
      return
    }
  }
  private pushStagedClient(clientId: string, port: number): Promise<void> {
    return this.adbService.configureDevice(clientId, port, true)
  }

  async stop(): Promise<void> {
    if (!this.isActive) return
    this.isActive = false
    if (this.intervalId) clearInterval(this.intervalId)
    if (this.heartbeatIntervalId) clearInterval(this.heartbeatIntervalId)
    this.intervalId = null
    this.heartbeatIntervalId = null
    this.intervalBusy = false
    this.heartbeatBusy = false
    for (const timer of this.clientUpdateTimers.values()) clearTimeout(timer)
    this.clientUpdateTimers.clear()
    this.autoUpdateAttempted.clear()
    this.portReadyDevices.clear()
    this.clients = []
  }

  isRunning(): boolean {
    return this.isActive
  }

  getClients(): Client[] {
    return this.clients
  }

  getClientById(clientId: string): Client | undefined {
    const internalId = this.getInternalId(clientId)
    return this.clients.find((client) => client.identifiers[this.id]?.id === internalId)
  }

  public async updateClient(
    clientId: string,
    newClient: Partial<Client>,
    notify = true
  ): Promise<Client | undefined> {
    try {
      const internalId = this.getInternalId(clientId)
      const index = this.clients.findIndex(
        (client) => client.identifiers[this.id]?.id === internalId
      )
      if (index === -1) {
        console.error(`Unable to find the client for id ${clientId}`)
        return undefined
      }

      const client = this.clients[index]
      // a deeper merge of clients ensuring no important data is lost
      const updatedClient = ClientIdentificationService.mergeClients(client, newClient as Client)

      this.clients[index] = updatedClient
      if (notify) this.emit(PlatformEvent.CLIENT_UPDATED, updatedClient)
      return updatedClient
    } catch (error) {
      console.error('Error updating client:', error)
      this.emit(
        PlatformEvent.ERROR,
        error instanceof Error
          ? error
          : new Error('Unknown error occurred updating client: ' + handleError(error), {
              cause: error
            })
      )
    }
    return undefined
  }

  async refreshClients(progressMultiplier: number = 1): Promise<boolean> {
    progressBus.startOperation(
      ProgressChannel.REFRESH_CLIENTS,
      'Refreshing ADB',
      'Refreshing ADB',
      [
        {
          channel: ProgressChannel.ST_ADB_REFRESH,
          weight: 100 * progressMultiplier
        },
        {
          channel: ProgressChannel.BLANK, // this is to set the transform on the sub operations
          weight: 100 * (1 - progressMultiplier)
        }
      ]
    )

    await this.refreshDevices()
    progressBus.complete(ProgressChannel.ST_ADB_REFRESH, 'Refreshed ADB Devices')
    progressBus.update(ProgressChannel.REFRESH_CLIENTS, 'Refreshed Devices')
    return true
  }

  async sendData(
    clientId: string,
    _data: DeskThingToDeviceCore & { app?: string }
  ): Promise<boolean> {
    const internalId = this.getInternalId(clientId)
    logger.warn('Unable to send data via ADB! Failed.')
    if (!internalId) return false
    return false
  }

  async broadcastData(_data: DeskThingToDeviceCore & { app?: string }): Promise<void> {
    return
  }

  getStatus(): PlatformStatus {
    return {
      isActive: this.isActive,
      clients: this.clients,
      uptime: this.isActive ? Date.now() - this.startTime : 0
    }
  }
}
