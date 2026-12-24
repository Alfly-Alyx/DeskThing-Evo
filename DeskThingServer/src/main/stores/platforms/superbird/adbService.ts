import { handleAdbCommands } from '../../../handlers/adbHandler'
import logger from '@server/utils/logger'
import { ClientConnectionMethod } from '@deskthing/types'
import { join } from 'path'
import { app } from 'electron'
import * as fs from 'fs'
import { ClientManifest } from '@deskthing/types'
import {
  getClientManifest,
  setManifestJS,
  updateManifest
} from '@server/services/client/clientService'
import { progressBus } from '@server/services/events/progressBus'
import { ProgressChannel, SCRIPT_IDs, ScriptConfig } from '@shared/types'
import { ADBServiceClass } from '@shared/stores/adbServiceClass'
import { restartScript } from '@server/services/adb/restartScript'
import { handleError } from '@server/utils/errorHandler'
import { proxyScript } from '@server/services/adb/proxyScript'
import { storeProvider } from '@server/stores/storeProvider'
import { hasListeningTcpPort } from './adbDeviceParser'
import { readDeskThingInventory, selectDeskThings } from '@server/services/adbIsolationPolicy'
import { getIsolatedAdbGeneration } from '@server/services/adbIsolation'

export class ADBService implements ADBServiceClass {
  private commandQueues: {
    [deviceId: string]: {
      command: string
      resolve: (value: string) => void
      reject: (error: unknown) => void
    }[]
  } = {}
  private blacklist: string[] = []
  private deviceTransports = new Map<string, { transportId?: string; generation: number }>()
  private transportGeneration = 0

  constructor() {
    this.initialize()
  }

  private initialize = async (): Promise<void> => {
    const settingStore = await storeProvider.getStore('settingsStore')
    const blacklist = await settingStore.getSetting('adb_blacklist')

    this.blacklist = blacklist || []

    settingStore.on('adb_blacklist', (blacklist) => {
      this.blacklist = blacklist || []
    })

  }

  public async sendCommand(command: string, deviceId?: string): Promise<string> {
    const queueKey = deviceId || 'default'

    if (deviceId && this.blacklist.includes(deviceId)) {
      logger.warn(`Blocked ADB command for blacklisted device: ${deviceId}`, {
        function: 'sendCommand',
        source: 'ADBService'
      })
      return Promise.reject(new Error(`Device ${deviceId} is blacklisted`))
    }

    return new Promise((resolve, reject) => {
      const queueItem = { command, resolve, reject }

      if (!this.commandQueues[queueKey]) {
        this.commandQueues[queueKey] = []
      }

      this.commandQueues[queueKey].push(queueItem)

      if (this.commandQueues[queueKey].length === 1) {
        this.processNextCommand(queueKey)
      }
    })
  }

  public async sendCommandImmediate(command: string, deviceId?: string): Promise<string> {
    if (deviceId && this.blacklist.includes(deviceId)) {
      logger.warn(`Blocked immediate ADB command for blacklisted device: ${deviceId}`, {
        function: 'sendCommandImmediate',
        source: 'ADBService'
      })
      throw new Error(`Device ${deviceId} is blacklisted`)
    }

    const finalCommand = deviceId ? `-s ${deviceId} ${command}` : command
    return handleAdbCommands(finalCommand)
  }

  private async processNextCommand(queueKey: string): Promise<void> {
    const currentItem = this.commandQueues[queueKey][0]
    if (!currentItem) return

    try {
      let finalCommand = currentItem.command
      if (queueKey !== 'default') {
        finalCommand = `-s ${queueKey} ${finalCommand}`
      }

      const result = await handleAdbCommands(finalCommand)
      currentItem.resolve(result)
    } catch (error) {
      currentItem.reject(error)
    } finally {
      this.commandQueues[queueKey].shift()
      if (this.commandQueues[queueKey].length > 0) {
        this.processNextCommand(queueKey)
      }
    }
  }

  public async runScript(scriptId: SCRIPT_IDs, scriptConfig: ScriptConfig): Promise<string> {
    try {
      switch (scriptId) {
        case SCRIPT_IDs.RESTART: {
          logger.info(`Running Restart Script on device ${scriptConfig.deviceId}`, {
            function: 'runScript',
            source: 'ADBService'
          })
          const result = await restartScript(this, scriptConfig)
          logger.info(
            `Completed Restart Script for ${scriptConfig.deviceId} with result: ${result}`,
            {
              function: 'runScript',
              source: 'ADBService'
            }
          )
          return result
        }
        case SCRIPT_IDs.PROXY: {
          logger.info(`Running Proxy Script on device ${scriptConfig.deviceId}`, {
            function: 'runScript',
            source: 'ADBService'
          })
          const result = await proxyScript(this, scriptConfig)
          logger.info(
            `Completed Proxy Script for ${scriptConfig.deviceId} with result: ${result}`,
            {
              function: 'runScript',
              source: 'ADBService'
            }
          )
          return result
        }
      }
    } catch (error) {
      logger.error(`Error running script ${scriptId} on device ${scriptConfig.deviceId}`, {
        error: error as Error,
        function: 'runScript',
        source: 'ADBService'
      })
      return handleError(error)
    }
  }

  /**
   * Lists the DeskThings that are ready for commands.
   *
   * @throws {Error} If ADB fails or times out. An empty list always means ADB
   * answered and no DeskThing is attached, so a stalled ADB is never taken for
   * an unplugged device. The known transports are kept: a replug or a new ADB
   * server changes the connection generation by itself.
   */
  public async getDevices(): Promise<string[]> {
    let response: string
    try {
      response = await this.sendCommand('devices -l')
    } catch (error) {
      logger.error('Failed to get ADB devices', {
        error: error as Error,
        function: 'getDevices',
        source: 'ADBService'
      })
      throw error
    }
    try {
      const devices = selectDeskThings(
        readDeskThingInventory(response, false),
        undefined,
        this.blacklist
      )
      const currentSerials = new Set(devices.map((device) => device.serial))
      for (const serial of this.deviceTransports.keys()) {
        if (!currentSerials.has(serial)) this.deviceTransports.delete(serial)
      }
      for (const device of devices) {
        const previous = this.deviceTransports.get(device.serial)
        if (!previous || previous.transportId !== device.transportId) {
          this.deviceTransports.set(device.serial, {
            transportId: device.transportId,
            generation: ++this.transportGeneration
          })
        }
      }
      return devices.map((device) => device.serial)
    } catch (error) {
      // ADB answered with an inventory that cannot be trusted, such as the same
      // serial twice: no DeskThing is usable until it settles.
      this.deviceTransports.clear()
      logger.error('Unusable ADB device list', {
        error: error as Error,
        function: 'getDevices',
        source: 'ADBService'
      })
      return []
    }
  }

  public async openPort(deviceId: string, port: number): Promise<void> {
    await this.sendCommand(`reverse tcp:${port} tcp:${port}`, deviceId)
  }

  /** A serial alone cannot distinguish a replug or a freshly restarted server. */
  public getConnectionGeneration(deviceId: string): string | undefined {
    const transport = this.deviceTransports.get(deviceId)
    if (!transport) return undefined
    const server = process.platform === 'win32' ? getIsolatedAdbGeneration() : 'shared'
    if (!server) return undefined
    return JSON.stringify([server, transport.generation])
  }

  /** True or false when the device answered; undefined when it could not be inspected. */
  public async isReversePortOpen(deviceId: string, port: number): Promise<boolean | undefined> {
    try {
      // Car Thing's old adbd can drop its entire USB transport when asked for
      // `adb reverse --list`. The reverse mapping creates a listening socket on
      // the device, so inspect the kernel TCP table using a plain shell command.
      const response = await this.sendCommand(
        'shell "cat /proc/net/tcp /proc/net/tcp6 2>/dev/null"',
        deviceId
      )
      return hasListeningTcpPort(response, port)
    } catch (error) {
      logger.debug(`Unable to inspect ADB reverse tunnel for ${deviceId}: ${handleError(error)}`, {
        function: 'isReversePortOpen',
        source: 'ADBService'
      })
      return undefined
    }
  }

  public async restartChromium(deviceId: string): Promise<void> {
    await this.sendCommand('shell supervisorctl restart chromium', deviceId)
  }

  public async isDeviceClientHealthy(deviceId: string): Promise<boolean> {
    const webAppPath = '/usr/share/qt-superbird-app/webapp'

    try {
      await this.sendCommand(`shell test -s ${webAppPath}/index.html`, deviceId)
      await this.sendCommand(`shell test -s ${webAppPath}/manifest.json`, deviceId)
      await this.sendCommand(`shell test -d ${webAppPath}/assets`, deviceId)

      const emptyAssets = await this.sendCommand(
        `shell find ${webAppPath}/assets -type f -size 0 -print`,
        deviceId
      )
      return emptyAssets.trim().length === 0
    } catch (error) {
      logger.warn(`DeskThing client integrity check failed for ${deviceId}`, {
        error: error as Error,
        function: 'isDeviceClientHealthy',
        source: 'ADBService'
      })
      return false
    }
  }

  public async pushWebApp(deviceId: string, sourcePath: string): Promise<void> {
    const webAppPath = '/usr/share/qt-superbird-app/webapp'
    const backupPath = '/tmp/deskthing-evo-webapp-backup'
    const maintenancePath = '/var/run/deskthing_host_maintenance'

    // Keep the firmware watchdog from cycling USB during the long transfer.
    // The device expires this lease if the desktop process disappears.
    await this.sendCommandImmediate(`shell "echo active > ${maintenancePath}"`, deviceId)

    try {
      progressBus.update(ProgressChannel.PUSH_SCRIPT, 'Remounting filesystem', 60)
      await this.sendCommand('shell mount -o remount,rw /', deviceId)

      let hasPreviousClient = true
      try {
        await this.sendCommand(`shell test -d ${webAppPath}`, deviceId)
      } catch {
        hasPreviousClient = false
      }

      progressBus.update(ProgressChannel.PUSH_SCRIPT, 'Preparing safe client backup', 65)
      await this.sendCommand(`shell rm -rf ${backupPath}`, deviceId)
      if (hasPreviousClient) {
        await this.sendCommand(`shell mv ${webAppPath} ${backupPath}`, deviceId)
      }

      try {
        progressBus.update(ProgressChannel.PUSH_SCRIPT, 'Pushing new webapp', 75)
        await this.sendCommand(`push "${sourcePath}/" ${webAppPath}`, deviceId)

        progressBus.update(ProgressChannel.PUSH_SCRIPT, 'Verifying client integrity', 85)
        if (!(await this.isDeviceClientHealthy(deviceId))) {
          throw new Error('The transferred DeskThing client contains missing or empty files')
        }

        await this.sendCommand('shell sync', deviceId)
        if (hasPreviousClient) {
          await this.sendCommand(`shell rm -rf ${backupPath}`, deviceId)
        }
      } catch (error) {
        logger.error(`Failed to install the DeskThing client on ${deviceId}; restoring backup`, {
          error: error as Error,
          function: 'pushWebApp',
          source: 'ADBService'
        })

        try {
          await this.sendCommand(`shell rm -rf ${webAppPath}`, deviceId)
          if (hasPreviousClient) {
            await this.sendCommand(`shell mv ${backupPath} ${webAppPath}`, deviceId)
          }
          await this.sendCommand('shell sync', deviceId)
        } catch (restoreError) {
          logger.error(`Failed to restore the previous DeskThing client on ${deviceId}`, {
            error: restoreError as Error,
            function: 'pushWebApp',
            source: 'ADBService'
          })
        }

        throw error
      }
    } finally {
      try {
        await this.sendCommandImmediate(`shell rm -f ${maintenancePath}`, deviceId)
      } catch (error) {
        logger.warn(`Unable to clear maintenance lease for ${deviceId}`, {
          error: error as Error,
          function: 'pushWebApp',
          source: 'ADBService'
        })
      }
    }
  }

  public async getDeviceManifest(deviceId: string): Promise<ClientManifest | null> {
    const response = await this.sendCommand(
      `shell cat /usr/share/qt-superbird-app/webapp/manifest.json`,
      deviceId
    )
    return JSON.parse(response) as ClientManifest
  }

  public async getDeviceManifestVersion(deviceId: string): Promise<string> {
    try {
      const manifestData = await this.getDeviceManifest(deviceId)
      return manifestData?.version || '0.0.0'
    } catch (error) {
      logger.error('(nonfatal) Error getting device manifest version!', {
        error: error as Error,
        store: 'adbService',
        method: 'getDeviceManifestVersion'
      })
      return '0.0.0'
    }
  }

  private async checkForClient(): Promise<boolean> {
    const userDataPath = app.getPath('userData')
    const manifestPath = join(userDataPath, 'webapp', 'manifest.json')
    return fs.existsSync(manifestPath)
  }

  public async configureDevice(
    deviceId: string,
    port: number,
    forcePush: boolean = false,
    attempts: number = 0
  ): Promise<void> {
    progressBus.start(ProgressChannel.CONFIGURE_DEVICE, 'Configure Device', 'Opening port')

    const result = await new Promise((resolve) => {
      this.openPort(deviceId, port)
        .then(() => resolve(true))
        .catch(() => resolve(false))
    })
    progressBus.update(
      ProgressChannel.CONFIGURE_DEVICE,
      `Port opened ${result ? 'successfully' : 'unsuccessfully'}`,
      5
    )

    progressBus.update(ProgressChannel.CONFIGURE_DEVICE, 'Finding Client', 10)

    const clientExists = await this.checkForClient()
    if (!clientExists) {
      if (attempts > 2) {
        progressBus.error(
          ProgressChannel.CONFIGURE_DEVICE,
          'Reached max attempts',
          'Client not found'
        )
        throw new Error('Client not found and was not able to be downloaded automatically')
      }

      progressBus.warn(
        ProgressChannel.CONFIGURE_DEVICE,
        'Attempting to download latest',
        'Client not found'
      )

      const clientStore = await storeProvider.getStore('clientStore')

      const clientManifest = await clientStore.downloadLatestClient()

      if (!clientManifest) {
        throw new Error('Client not found and was not able to be downloaded automatically')
      }

      await this.configureDevice(deviceId, port, forcePush, attempts + 1)
      return
    }

    // Successfully downloaded the latest client, can move on

    progressBus.update(ProgressChannel.CONFIGURE_DEVICE, 'Getting device version', 20)

    const deviceVersion = await this.getDeviceManifestVersion(deviceId)

    progressBus.update(ProgressChannel.CONFIGURE_DEVICE, 'Getting device manifest', 30)

    const clientManifest = await getClientManifest()

    progressBus.update(ProgressChannel.CONFIGURE_DEVICE, 'Checking for updates', 40)

    if (clientManifest && (deviceVersion !== clientManifest.version || forcePush)) {
      progressBus.update(ProgressChannel.CONFIGURE_DEVICE, 'Extracting webapp', 40)
      const userDataPath = app.getPath('userData')
      const extractDir = join(userDataPath, 'webapp')

      const deviceContext = {
        connectionId: deviceId,
        context: {
          method: ClientConnectionMethod.ADB,
          name: 'Car Thing',
          id: 4,
          ip: 'localhost',
          // The port the tunnel was just opened on: a saved custom port must
          // reach the Car Thing's client too, not only the PC side.
          port
        }
      }

      try {
        // Modify both manifests copied to the device, then always restore the
        // locally staged client so a failed transfer cannot poison later runs.
        await setManifestJS(deviceContext)
        await updateManifest(deviceContext)

        progressBus.update(ProgressChannel.CONFIGURE_DEVICE, 'Pushing webapp', 50)
        await this.pushWebApp(deviceId, extractDir)
      } finally {
        const localContext = {
          connectionId: clientManifest.connectionId,
          context: clientManifest.context
        }
        await setManifestJS(localContext)
        await updateManifest(localContext)
      }
    }

    progressBus.update(ProgressChannel.CONFIGURE_DEVICE, 'Restarting Chromium', 90)
    await this.restartChromium(deviceId)
    progressBus.complete(ProgressChannel.CONFIGURE_DEVICE, 'Configuration complete!')
  }

  public async getDeviceVersion(deviceId: string): Promise<string> {
    try {
      const versionResponse = await this.sendCommand('shell cat /etc/superbird/version', deviceId)
      if (versionResponse) {
        const versionMatch = versionResponse.match(/SHORT_VERSION\s+(\S+)/)
        if (versionMatch) {
          return versionMatch[1].trim()
        }
      }
      return '0.0.0'
    } catch (error) {
      logger.error('Failed to get device version', {
        error: error as Error,
        function: 'getDeviceVersion',
        source: 'ADBService'
      })
      return '0.0.0'
    }
  }

  public async getDeviceUSID(deviceId: string): Promise<string | undefined> {
    try {
      const usidResponse = await this.sendCommand('shell cat /sys/class/efuse/usid', deviceId)
      return usidResponse?.trim()
    } catch (error) {
      logger.error('Failed to get device USID', {
        error: error as Error,
        function: 'getDeviceUSID',
        source: 'ADBService'
      })
      return undefined
    }
  }

  public async getDeviceMacBT(deviceId: string): Promise<string | undefined> {
    try {
      const macBtResponse = await this.sendCommand('shell cat /sys/class/efuse/mac_bt', deviceId)
      return macBtResponse
        ?.split('\n')
        .map((line) => line.trim())
        .join(' ')
    } catch (error) {
      logger.error('Failed to get device MAC BT', {
        error: error as Error,
        function: 'getDeviceMacBT',
        source: 'ADBService'
      })
      return undefined
    }
  }

  /**
   * Sets the device screen brightness for a specific device.
   *
   * @param deviceId The unique identifier of the device
   * @param value Brightness level from 0-100 (percentage)
   * @throws {Error} If the command to set brightness fails
   */
  public async setBrightness(deviceId: string, value: number): Promise<void> {
    const transformedValue = Math.round(245 - (value * (245 - 1)) / 100)
    await this.sendCommand(
      `shell echo ${transformedValue} > /sys/devices/platform/backlight/backlight/aml-bl/brightness`,
      deviceId
    )
  }

  public async restartDevice(deviceId: string): Promise<void> {
    await this.sendCommand('shell reboot', deviceId)
  }

  public async shutdownDevice(deviceId: string): Promise<void> {
    await this.sendCommand('shell poweroff', deviceId)
  }

  /**
   * Retrieves the current screen brightness of a specific device.
   *
   * @param deviceId The unique identifier of the device
   * @returns A number representing the brightness level from 0-100 (percentage)
   * @throws {Error} If the command to read brightness fails
   */
  public async getDeviceBrightness(deviceId: string): Promise<number> {
    const response = await this.sendCommand(
      'shell cat /sys/devices/platform/backlight/backlight/aml-bl/brightness',
      deviceId
    )
    const transformedValue = parseInt(response)
    return Math.round((245 - transformedValue) * (100 / 245))
  }

  public async getSupervisorStatus(deviceId: string): Promise<Record<string, string>> {
    const response = await this.sendCommand('shell supervisorctl status', deviceId)
    const supervisorData: Record<string, string> = {}
    response.split('\n').forEach((line) => {
      const [name, status] = line.trim().split(/\s+/)
      if (name && status) {
        supervisorData[name] = status
      }
    })
    logger.debug(`Supervisor status: ${JSON.stringify(supervisorData)}`, {
      domain: 'adbService',
      function: 'getSupervisorStatus'
    })
    return supervisorData
  }

  public async toggleSupervisorService(
    deviceId: string,
    key: string,
    value: boolean
  ): Promise<void> {
    progressBus.startOperation(
      ProgressChannel.ST_ADB_SUPERVISOR,
      'Toggling Supervisor',
      'Toggling Supervisor',
      [
        {
          channel: ProgressChannel.ADB,
          weight: 100
        }
      ]
    )

    const action = value ? 'start' : 'stop'
    try {
      await this.sendCommand(`shell supervisorctl ${action} ${key}`, deviceId)
      progressBus.complete(ProgressChannel.ST_ADB_SUPERVISOR, 'Completed Successfully')
    } catch (error) {
      progressBus.error(
        ProgressChannel.ST_ADB_SUPERVISOR,
        handleError(error),
        handleError(error),
        'Error toggling supervisor'
      )
    }
  }
}
