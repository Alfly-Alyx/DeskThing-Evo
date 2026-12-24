/** Pure command and environment policy for the Windows DeskThing-only ADB server. */
import { EVO_USB_GUID } from './adbBundle'
import type { UsbEnrollmentReport } from './usbEnrollment'

export const EVO_ADB_PORT = 5038
export const EVO_ADB_HOST = '127.0.0.1'

export type AdbSelector =
  | { kind: 'serial'; value: string }
  | { kind: 'transport'; value: string }
  | { kind: 'usb' | 'local' }

export interface ParsedAdbCommand {
  globalArgs: string[]
  command: string
  commandArgs: string[]
  selector?: AdbSelector
  restrictedOptions: string[]
}

/** Split host arguments without treating Windows path backslashes as escapes. */
export const splitAdbArgs = (input: string): string[] => {
  const tokens: string[] = []
  let token = ''
  let quote: '"' | "'" | undefined
  let started = false
  for (let i = 0; i < input.length; i++) {
    const character = input[i]
    if (character === '\0' || character === '\r' || character === '\n') {
      if (character === '\0' || !quote) throw new Error('Invalid control character in ADB command')
    }
    if (quote) {
      if (character === quote) quote = undefined
      else if (quote === '"' && character === '\\' && input[i + 1] === '"') {
        token += '"'
        i++
      } else token += character
    } else if (character === '"' || character === "'") {
      quote = character
      started = true
    } else if (/\s/.test(character)) {
      if (started) tokens.push(token)
      token = ''
      started = false
    } else {
      token += character
      started = true
    }
  }
  if (quote) throw new Error('Unterminated quote in ADB command')
  if (started) tokens.push(token)
  return tokens
}

export const parseAdbCommand = (input: string): ParsedAdbCommand => {
  const tokens = splitAdbArgs(input)
  const parsed: ParsedAdbCommand = {
    globalArgs: [],
    command: '',
    commandArgs: [],
    restrictedOptions: []
  }
  let index = 0
  const setSelector = (selector: AdbSelector): void => {
    if (parsed.selector) throw new Error('Only one ADB device selector is allowed')
    parsed.selector = selector
  }
  while (index < tokens.length && tokens[index].startsWith('-')) {
    const flag = tokens[index++]
    if (flag === '--help' || flag === '-h' || flag === '--version') {
      if (index !== tokens.length) throw new Error('Unexpected arguments after ADB help/version')
      parsed.command = flag === '--version' ? 'version' : 'help'
      return parsed
    }
    if (flag === '-d' || flag === '-e') {
      setSelector({ kind: flag === '-d' ? 'usb' : 'local' })
      parsed.globalArgs.push(flag)
      continue
    }
    if (flag === '--exit-on-write-error') {
      parsed.globalArgs.push(flag)
      continue
    }
    if (flag === '-a') {
      parsed.restrictedOptions.push(flag)
      parsed.globalArgs.push(flag)
      continue
    }
    const option = flag.match(/^(-[stHPL])(.+)?$/)
    if (option) {
      const name = option[1]
      const value = option[2] || tokens[index++]
      if (!value || value.startsWith('-') || /[\r\n\0]/.test(value))
        throw new Error(`Missing or invalid value for ${name}`)
      parsed.globalArgs.push(name, value)
      if (name === '-s') setSelector({ kind: 'serial', value })
      else if (name === '-t') {
        if (!/^\d+$/.test(value)) throw new Error('Invalid ADB transport ID')
        setSelector({ kind: 'transport', value })
      } else parsed.restrictedOptions.push(name)
      continue
    }
    if (flag === '--one-device' || flag.startsWith('--one-device=')) {
      const value = flag === '--one-device' ? tokens[index++] : flag.slice('--one-device='.length)
      if (!value || value.startsWith('-')) throw new Error('Missing one-device selector')
      parsed.globalArgs.push('--one-device', value)
      parsed.restrictedOptions.push('--one-device')
      continue
    }
    throw new Error(`Unsupported ADB global option: ${flag}`)
  }
  parsed.command = tokens[index++] || ''
  if (!parsed.command) throw new Error('An ADB command is required')
  parsed.commandArgs = tokens.slice(index)
  return parsed
}

export const isParsedAdbServerKill = (parsed: ParsedAdbCommand): boolean =>
  parsed.command.toLowerCase() === 'kill-server'

export const assertIsolatedAdbCommand = (parsed: ParsedAdbCommand): void => {
  if (parsed.restrictedOptions.length || parsed.selector?.kind === 'local') {
    throw new Error(
      'EVO reserves its ADB server and USB device selection; host/port overrides are forbidden'
    )
  }
  if (['connect', 'pair', 'emu', 'tcpip', 'server'].includes(parsed.command.toLowerCase())) {
    throw new Error('This command is unavailable on the DeskThing-only USB ADB server')
  }
  if (
    ['kill-server', 'start-server'].includes(parsed.command.toLowerCase()) &&
    parsed.commandArgs.length
  ) {
    throw new Error('Unexpected arguments for an ADB server lifecycle command')
  }
}

export const createIsolatedAdbEnvironment = (source: NodeJS.ProcessEnv): NodeJS.ProcessEnv => {
  const environment: NodeJS.ProcessEnv = {}
  for (const [key, value] of Object.entries(source)) {
    if (!/^ADB_/i.test(key) && !/^ANDROID_ADB_/i.test(key) && !/^ANDROID_SERIAL$/i.test(key))
      environment[key] = value
  }
  environment.ADB_LIBUSB = '0'
  environment.ADB_MDNS_AUTO_CONNECT = '0'
  // AOSP accepts a limit below the first emulator port to disable the scan.
  environment.ADB_LOCAL_TRANSPORT_MAX_PORT = '0'
  return environment
}

export const isolatedAdbArgs = (args: readonly string[]): string[] => {
  // Explicit -H makes ADB refuse a local start-server; use a cleaned environment.
  return args[0]?.toLowerCase() === 'start-server'
    ? ['-P', String(EVO_ADB_PORT), ...args]
    : ['-H', EVO_ADB_HOST, '-P', String(EVO_ADB_PORT), ...args]
}

export interface DeskThingAdbIdentity {
  serial: string
  state: string
  transportId?: string
}

/** Recovery-only evidence: never enough to send a command to an offline device. */
const isIsolatedOfflineDeskThing = (serial: string, report: UsbEnrollmentReport): boolean => {
  if (!report.success || report.mode !== 'Discover' || report.nativeBackendOnly !== true)
    return false
  const devices = report.devices || []
  const matches = devices.filter((device) => device.serial === serial)
  if (matches.length !== 1) return false
  const device = matches[0]
  const instanceId = device.instanceId.toUpperCase()
  const physicalInstanceId = device.physicalInstanceId.toUpperCase()
  return (
    /^[A-Za-z0-9._-]+$/.test(serial) &&
    device.physicalInstanceId.split('\\').at(-1) === serial &&
    devices.filter((candidate) => candidate.instanceId.toUpperCase() === instanceId).length === 1 &&
    devices.filter((candidate) => candidate.physicalInstanceId.toUpperCase() === physicalInstanceId)
      .length === 1 &&
    !(report.rejectedCandidates || []).some(
      (candidate) => candidate.instanceId.toUpperCase() === instanceId
    ) &&
    device.status === 'OK' &&
    device.rejectionReason === null &&
    device.identification !== 'unverified' &&
    device.registryGuids.length === 1 &&
    device.registryGuids[0].toUpperCase() === EVO_USB_GUID &&
    device.activeIsolationVerified &&
    device.evoInterfaceActive &&
    !device.androidInterfaceActive &&
    !device.physicalReconnectRequired
  )
}

export const readDeskThingInventory = (
  response: string,
  requireExclusive: boolean,
  offlineRecoveryEvidence?: UsbEnrollmentReport
): DeskThingAdbIdentity[] => {
  const identities: DeskThingAdbIdentity[] = []
  const seenSerials = new Set<string>()
  for (const line of response.split(/\r?\n/).map((entry) => entry.trim())) {
    if (!line || line === 'List of devices attached') continue
    const [serial, state, ...tokens] = line.split(/\s+/)
    if (seenSerials.has(serial))
      throw new Error('Ambiguous DeskThing ADB inventory: duplicate serial')
    seenSerials.add(serial)
    const identified =
      tokens.includes('product:spotify-car-thing') && tokens.includes('model:Car_Thing')
    const verifiedOffline =
      requireExclusive &&
      state === 'offline' &&
      offlineRecoveryEvidence &&
      isIsolatedOfflineDeskThing(serial, offlineRecoveryEvidence)
    if ((!identified || (requireExclusive && state !== 'device')) && !verifiedOffline) {
      if (requireExclusive)
        throw new Error(
          'The private ADB server contains an unverified device; refusing the operation'
        )
      continue
    }
    if (!serial || !state) throw new Error('Ambiguous DeskThing ADB inventory')
    const transportId = tokens.find((token) => /^transport_id:\d+$/.test(token))?.slice(13)
    identities.push({ serial, state, transportId })
  }
  return identities
}

export const selectDeskThings = (
  devices: readonly DeskThingAdbIdentity[],
  selector: AdbSelector | undefined,
  blacklist: readonly string[]
): DeskThingAdbIdentity[] => {
  let selected = devices.filter(
    (device) => device.state === 'device' && !blacklist.includes(device.serial)
  )
  if (selector?.kind === 'serial')
    selected = selected.filter((device) => device.serial === selector.value)
  if (selector?.kind === 'transport')
    selected = selected.filter((device) => device.transportId === selector.value)
  if (selector?.kind === 'local') selected = []
  if (selector?.kind === 'usb' && selected.length > 1)
    throw new Error('More than one DeskThing matches the USB selector')
  return selected
}
