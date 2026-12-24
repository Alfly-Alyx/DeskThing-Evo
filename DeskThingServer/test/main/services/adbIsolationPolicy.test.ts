import { describe, expect, it } from 'vitest'
import type {
  UsbEnrollmentDevice,
  UsbEnrollmentReport
} from '../../../src/main/services/usbEnrollment'
import {
  assertIsolatedAdbCommand,
  createIsolatedAdbEnvironment,
  isolatedAdbArgs,
  isParsedAdbServerKill,
  parseAdbCommand,
  readDeskThingInventory,
  selectDeskThings,
  splitAdbArgs
} from '../../../src/main/services/adbIsolationPolicy'

const desk = 'desk-A device product:spotify-car-thing model:Car_Thing device:evt transport_id:11'
const another = 'desk-B device product:spotify-car-thing model:Car_Thing device:evt transport_id:12'

describe('isolated ADB argument policy', () => {
  it.each([
    'kill-server',
    '-s desk-A kill-server',
    '-sdesk-A KILL-SERVER',
    '-t 11 kill-server',
    '-t11 kill-server',
    '-d kill-server'
  ])('recognizes lifecycle command with selectors: %s', (command) => {
    const parsed = parseAdbCommand(command)
    expect(isParsedAdbServerKill(parsed)).toBe(true)
    expect(() => assertIsolatedAdbCommand(parsed)).not.toThrow()
  })
  it.each([
    '-P 5037 devices',
    '-P5037 kill-server',
    '-H localhost devices',
    '-Hremote devices',
    '-L tcp:5037 start-server',
    '-Ltcp:5037 kill-server',
    '-a start-server',
    '-e shell id',
    '--one-device serial start-server',
    '--one-device=serial start-server',
    '-s desk-A -P5037 kill-server'
  ])('rejects host routing or ownership overrides: %s', (command) => {
    expect(() => assertIsolatedAdbCommand(parseAdbCommand(command))).toThrow()
  })
  it.each(['connect phone:5555', 'pair phone:5555', 'emu kill', 'tcpip 5555', 'server nodaemon'])(
    'does not attach unrelated network or emulator devices: %s',
    (command) => {
      expect(() => assertIsolatedAdbCommand(parseAdbCommand(command))).toThrow()
    }
  )
  it('stops global parsing at the command, preserving shell flags and text', () => {
    const parsed = parseAdbCommand('-s desk-A shell "printf hello; echo -P 5037"')
    expect(parsed.commandArgs).toEqual(['printf hello; echo -P 5037'])
    expect(isParsedAdbServerKill(parseAdbCommand('shell echo kill-server'))).toBe(false)
    expect(() => assertIsolatedAdbCommand(parsed)).not.toThrow()
  })
  it('preserves Windows file paths, empty arguments and quoted scripts', () => {
    expect(splitAdbArgs('push "C:\\Users\\Some Name\\client" /tmp/client')).toEqual([
      'push',
      'C:\\Users\\Some Name\\client',
      '/tmp/client'
    ])
    expect(splitAdbArgs('shell ""')).toEqual(['shell', ''])
    expect(splitAdbArgs('shell "echo one\necho two"')).toEqual(['shell', 'echo one\necho two'])
  })
  it.each([
    '',
    '-s',
    '-t nope shell id',
    '-s A -s B reboot',
    '-s A -t 1 reboot',
    'shell "unfinished',
    'shell id\nkill-server',
    'kill-server\0'
  ])('fails closed on malformed global arguments: %s', (command) =>
    expect(() => parseAdbCommand(command)).toThrow()
  )
  it('uses explicit private routing except the ADB local-server startup special case', () => {
    expect(isolatedAdbArgs(['kill-server'])).toEqual([
      '-H',
      '127.0.0.1',
      '-P',
      '5038',
      'kill-server'
    ])
    expect(isolatedAdbArgs(['start-server'])).toEqual(['-P', '5038', 'start-server'])
  })
})

describe('isolated ADB environment', () => {
  it('removes case-insensitive inherited ADB overrides without mutating the parent', () => {
    const inherited = {
      PATH: 'system-bin',
      SystemRoot: 'C:\\Windows',
      ADB_SERVER_SOCKET: 'tcp:other:5037',
      adb_server_port: '5037',
      ANDROID_ADB_SERVER_PORT: '5037',
      ANDROID_ADB_SERVER_ADDRESS: 'elsewhere',
      android_serial: 'phone',
      ADB_LIBUSB: '1',
      ADB_MDNS_AUTO_CONNECT: '1',
      ADB_TRACE: 'all'
    }
    expect(createIsolatedAdbEnvironment(inherited)).toEqual({
      PATH: 'system-bin',
      SystemRoot: 'C:\\Windows',
      ADB_LIBUSB: '0',
      ADB_MDNS_AUTO_CONNECT: '0',
      ADB_LOCAL_TRANSPORT_MAX_PORT: '0'
    })
    expect(inherited.ADB_SERVER_SOCKET).toBe('tcp:other:5037')
    expect(inherited.ADB_LIBUSB).toBe('1')
  })
})

describe('private ADB inventory', () => {
  it('accepts multiple real DeskThings and selects serial or transport without hardcoded unit', () => {
    const inventory = readDeskThingInventory(`List of devices attached\n${desk}\n${another}`, true)
    expect(selectDeskThings(inventory, { kind: 'serial', value: 'desk-B' }, [])).toEqual([
      inventory[1]
    ])
    expect(selectDeskThings(inventory, { kind: 'transport', value: '11' }, [])).toEqual([
      inventory[0]
    ])
    expect(selectDeskThings(inventory, undefined, ['desk-A'])).toEqual([inventory[1]])
  })
  it.each([
    'phone device product:shiba model:Pixel_8 transport_id:4',
    'phone device product:spotify-car-thing-fake model:Car_Thing transport_id:4',
    'desk-offline offline transport_id:4',
    'emulator-5554 offline'
  ])('refuses any unknown private-server entry, including offline: %s', (other) => {
    expect(() => readDeskThingInventory(`${desk}\n${other}`, true)).toThrow(/unverified/)
  })
  it('can filter a shared non-Windows inventory without acting on phones', () => {
    expect(
      readDeskThingInventory(`${desk}\nphone device product:shiba model:Pixel_8`, false)
    ).toHaveLength(1)
  })
  it('allows empty private inventory for server-only recovery', () => {
    expect(readDeskThingInventory('List of devices attached\n', true)).toEqual([])
  })
  it('rejects duplicate serials and ambiguous USB selectors', () => {
    expect(() => readDeskThingInventory(`${desk}\n${desk}`, true)).toThrow(/Ambiguous/)
    expect(() =>
      selectDeskThings(readDeskThingInventory(`${desk}\n${another}`, true), { kind: 'usb' }, [])
    ).toThrow(/More than one/)
  })
})

describe('offline recovery identity evidence', () => {
  const usb = (serial: string): UsbEnrollmentDevice => ({
    serial,
    instanceId: `USB\\VID_1D6B&PID_1014\\${serial}`,
    physicalInstanceId: `USB\\VID_1D6B&PID_1014\\${serial}`,
    usbIdentity: 'VID_1D6B&PID_1014',
    status: 'OK',
    busReportedDeviceDescription: 'Superbird',
    registryGuids: ['{A3E947AF-6E98-4B0C-9D86-38D91B97E1C2}'],
    androidInterfaceActive: false,
    evoInterfaceActive: true,
    activeIsolationVerified: true,
    physicalReconnectRequired: false,
    identification: 'existing-evo-interface',
    canEnroll: false,
    rejectionReason: null
  })
  const report = (devices = [usb('desk-A')]): UsbEnrollmentReport => ({
    schemaVersion: 1,
    mode: 'Discover',
    success: true,
    nativeBackendOnly: true,
    devices
  })
  const offline = 'desk-A offline transport_id:11'

  it('accepts multiple independently correlated offline DeskThings but selects none for reboot', () => {
    const devices = readDeskThingInventory(
      `${offline}\ndesk-B offline transport_id:12`,
      true,
      report([usb('desk-A'), usb('desk-B')])
    )
    expect(devices).toHaveLength(2)
    expect(selectDeskThings(devices, undefined, [])).toEqual([])
  })
  it.each([
    { success: false },
    { mode: 'Status' as const },
    { rejectedCandidates: [{ instanceId: 'USB\\VID_1D6B&PID_1014\\desk-A', reason: 'ambiguous' }] }
  ])(
    'requires a successful fresh discovery without a rejected matching interface: %j',
    (invalid) => {
      expect(() => readDeskThingInventory(offline, true, { ...report(), ...invalid })).toThrow(
        /unverified/
      )
    }
  )
  it('does not accept two serials claimed by the same interface or physical device', () => {
    const first = usb('desk-A')
    const other = usb('desk-B')
    expect(() =>
      readDeskThingInventory(
        offline,
        true,
        report([first, { ...other, instanceId: first.instanceId }])
      )
    ).toThrow(/unverified/)
    expect(() =>
      readDeskThingInventory(
        offline,
        true,
        report([first, { ...other, physicalInstanceId: first.physicalInstanceId }])
      )
    ).toThrow(/unverified/)
  })
  it('does not use offline evidence to filter unrelated shared-server devices', () => {
    expect(readDeskThingInventory(offline, false, report())).toEqual([])
  })
})
