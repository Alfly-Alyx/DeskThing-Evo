import path from 'path'
import { execFile } from 'child_process'
import getPlatform from '@server/utils/get-platform'
import Logger from '@server/utils/logger'
import { storeProvider } from '../stores/storeProvider'
import { progressBus } from '@server/services/events/progressBus'
import { ProgressChannel } from '@shared/types'
import {
  ensureIsolatedAdbReady,
  getIsolatedAdbGeneration,
  prepareIsolatedAdbBundle
} from '@server/services/adbIsolation'
import { discoverDeskThingUsb } from '@server/services/usbEnrollment'
import {
  assertIsolatedAdbCommand,
  createIsolatedAdbEnvironment,
  isolatedAdbArgs,
  isParsedAdbServerKill,
  parseAdbCommand,
  readDeskThingInventory,
  selectDeskThings,
  type ParsedAdbCommand
} from '@server/services/adbIsolationPolicy'

const ADB_DEVICE_DISCOVERY_TIMEOUT_MS = 8_000
const ADB_CRITICAL_COMMAND_TIMEOUT_MS = 5_000
const ADB_FILE_TRANSFER_TIMEOUT_MS = 180_000
const ADB_DEFAULT_TIMEOUT_MS = 30_000

const parsedCommandTimeoutMs = (parsed: ParsedAdbCommand): number => {
  const name = parsed.command.toLowerCase()
  if (name === 'devices') return ADB_DEVICE_DISCOVERY_TIMEOUT_MS
  if (
    name === 'reverse' ||
    parsed.commandArgs.some(
      (arg) =>
        arg.includes('/var/run/deskthing_host_heartbeat') ||
        arg.includes('/var/run/deskthing_host_maintenance')
    )
  ) {
    return ADB_CRITICAL_COMMAND_TIMEOUT_MS
  }
  if (['push', 'pull', 'install'].includes(name)) return ADB_FILE_TRANSFER_TIMEOUT_MS
  const [interpreter, script, action, stage] = parsed.commandArgs
  // A two-slot, explicitly requested firmware transaction may need time to
  // flush storage and restore read-only mounts. Do not cut it off at the
  // ordinary shell deadline. Only the exact UUID-staged installer qualifies.
  if (
    name === 'shell' &&
    parsed.commandArgs.length === 4 &&
    interpreter === 'sh' &&
    ['check', 'install'].includes(action) &&
    /^\/tmp\/evo-usb-isolation-[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(stage) &&
    script === `${stage}/install.sh`
  )
    return ADB_FILE_TRANSFER_TIMEOUT_MS
  return ADB_DEFAULT_TIMEOUT_MS
}

export const getAdbCommandTimeoutMs = (command: string): number =>
  parsedCommandTimeoutMs(parseAdbCommand(command))

/** Independent deadline also covers inherited daemon stdout handles on Windows. */
const executeAdb = (
  executable: string,
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
  timeoutMs: number
): Promise<string> =>
  new Promise((resolve, reject) => {
    let settled = false
    let deadline: ReturnType<typeof setTimeout> | undefined
    const child = execFile(
      executable,
      args,
      { cwd, env, windowsHide: true },
      (error, stdout, stderr) => {
        if (settled) return
        settled = true
        if (deadline) clearTimeout(deadline)
        if (error) reject(new Error(`ADB Error: ${stderr || error.message}`))
        else resolve(stdout)
      }
    )
    if (!settled) {
      deadline = setTimeout(() => {
        if (settled) return
        settled = true
        // The command child only, never all processes named adb.exe.
        child.kill('SIGKILL')
        reject(new Error(`ADB command timed out after ${timeoutMs} ms`))
      }, timeoutMs)
    }
  })

// Per-device queues do not protect the lifecycle of the private server itself.
let isolatedTransaction: Promise<unknown> = Promise.resolve()
const runIsolatedTransaction = <T>(operation: () => Promise<T>): Promise<T> => {
  const result = isolatedTransaction.then(operation, operation)
  isolatedTransaction = result.catch(() => undefined)
  return result
}

// The device list that guards every command. The periodic loops list devices
// and then immediately send a command; asking the private server twice within
// a second, for the same server, only costs another evo-adb.exe start.
const GATE_LISTING_REUSE_MS = 1_000
let gateListing: { text: string; at: number; generation: string } | undefined

const handleCommand = async (parsed: ParsedAdbCommand): Promise<string> => {
  const isolated = process.platform === 'win32'
  if (isolated) assertIsolatedAdbCommand(parsed)
  const settingsStore = await storeProvider.getStore('settingsStore')
  const blacklist = (await settingsStore.getSetting('adb_blacklist')) || []
  const useGlobalADB = !isolated && (await settingsStore.getSetting('adb_useGlobal'))
  const isDevelopment = process.env.NODE_ENV === 'development'
  const sourceDirectory = isDevelopment
    ? path.join(__dirname, '..', '..', '..', 'adb_source', getPlatform())
    : path.join(process.resourcesPath, getPlatform())
  const { adbPath, execPath } = isolated
    ? await prepareIsolatedAdbBundle(sourceDirectory)
    : { adbPath: path.join(sourceDirectory, 'adb'), execPath: sourceDirectory }
  const selectedAdb = useGlobalADB ? 'adb' : adbPath
  const env = isolated ? createIsolatedAdbEnvironment(process.env) : { ...process.env }
  const run = (args: string[], timeoutMs = ADB_DEFAULT_TIMEOUT_MS): Promise<string> =>
    executeAdb(selectedAdb, isolated ? isolatedAdbArgs(args) : args, execPath, env, timeoutMs)

  const killRequested = isParsedAdbServerKill(parsed)
  if (isolated)
    await ensureIsolatedAdbReady(
      { adbPath, execPath, env },
      {
        // A frozen server cannot answer its own restart request.
        recoverNow: killRequested,
        onRecovery: (message) =>
          Logger.info(message, { source: 'adbHandler', function: 'ensureIsolatedAdbReady' })
      }
    )

  const commandName = parsed.command.toLowerCase()
  let listing: string | undefined
  if (isolated || killRequested) {
    const routing = isolated
      ? []
      : parsed.globalArgs.filter((arg, index, all) => {
          // Device selectors apply only after positive identification, not to the list.
          return (
            ['-H', '-P', '-L'].includes(arg) ||
            (index > 0 && ['-H', '-P', '-L'].includes(all[index - 1]))
          )
        })
    const generation = isolated ? getIsolatedAdbGeneration() : undefined
    const reusable =
      isolated &&
      !killRequested &&
      commandName !== 'devices' &&
      generation !== undefined &&
      gateListing?.generation === generation &&
      Date.now() - gateListing.at < GATE_LISTING_REUSE_MS
    if (reusable && gateListing) {
      listing = gateListing.text
    } else {
      gateListing = undefined
      listing = await run([...routing, 'devices', '-l'], ADB_DEVICE_DISCOVERY_TIMEOUT_MS)
      if (isolated && !killRequested && generation !== undefined)
        gateListing = { text: listing, at: Date.now(), generation }
    }
    let devices: ReturnType<typeof readDeskThingInventory>
    try {
      devices = readDeskThingInventory(listing, isolated)
    } catch (error) {
      if (!isolated || !killRequested) throw error
      // A stalled adbd omits its product/model. Only a fresh, unique PnP
      // interface already active exclusively under EVO can prove this case.
      const evidence = await discoverDeskThingUsb()
      devices = readDeskThingInventory(listing, true, evidence)
    }
    const selected = selectDeskThings(devices, parsed.selector, blacklist)

    if (killRequested) {
      if (parsed.commandArgs.length) throw new Error('Unexpected arguments for kill-server')
      const failures: string[] = []
      for (const device of selected) {
        try {
          await run([...routing, '-s', device.serial, 'shell', 'reboot'])
        } catch (error) {
          failures.push(
            `${device.serial}: ${error instanceof Error ? error.message : String(error)}`
          )
        }
      }
      // Non-Windows keeps the prior phone-safe behavior: targeted reboot only.
      // Windows owns the verified private server, so may actually stop it.
      const offlineCount = devices.filter((device) => device.state === 'offline').length
      if (isolated) {
        await run(['kill-server'])
        if (offlineCount) await ensureIsolatedAdbReady({ adbPath, execPath, env })
      }
      if (failures.length)
        throw new Error(
          `ADB recovery completed, but some DeskThing reboot requests failed: ${failures.join('; ')}`
        )
      return isolated
        ? offlineCount
          ? `Restart requested for ${selected.length} online DeskThing device(s); EVO ADB server restarted. ${offlineCount} offline DeskThing device(s) could not receive a reboot command`
          : `Restart requested for ${selected.length} DeskThing device(s); EVO ADB server stopped`
        : `Restart requested for ${selected.length} DeskThing device(s); shared ADB server kept running`
    }

    if (isolated && parsed.selector && selected.length !== 1) {
      throw new Error('The selected device is unavailable, unverified or blacklisted')
    }
    // Prevent implicit device selection from targeting a blacklisted device.
    const hostCommands = new Set([
      'devices',
      'start-server',
      'help',
      'version',
      'host-features',
      'mdns'
    ])
    if (isolated && !parsed.selector && !hostCommands.has(commandName)) {
      if (selected.length !== 1)
        throw new Error('Choose one available DeskThing for this operation')
      return run(
        ['-s', selected[0].serial, parsed.command, ...parsed.commandArgs],
        parsedCommandTimeoutMs(parsed)
      )
    }
  }

  if (
    isolated &&
    commandName === 'devices' &&
    parsed.commandArgs.length === 1 &&
    parsed.commandArgs[0] === '-l'
  ) {
    return listing || ''
  }
  // Readiness already started and verified this exact local server.
  if (isolated && commandName === 'start-server') return 'EVO ADB server ready'
  return run(
    [...parsed.globalArgs, parsed.command, ...parsed.commandArgs],
    parsedCommandTimeoutMs(parsed)
  )
}

export const handleAdbCommands = async (command: string): Promise<string> => {
  const update = progressBus.start(ProgressChannel.ADB, 'ADB - Runner', 'Executing ADB Command')
  try {
    const parsed = parseAdbCommand(command)
    update(
      process.platform === 'win32' ? 'Using the dedicated EVO ADB server' : 'Executing ADB command',
      10
    )
    const response =
      process.platform === 'win32'
        ? await runIsolatedTransaction(() => handleCommand(parsed))
        : await handleCommand(parsed)
    progressBus.complete(ProgressChannel.ADB, 'ADB Success!')
    return response
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    progressBus.error(ProgressChannel.ADB, 'ADB Error', message)
    Logger.error(message, { source: 'adbHandler', function: 'handleAdbCommands' })
    throw error
  }
}
