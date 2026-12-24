import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { UsbEnrollmentDevice } from '../../../src/main/services/usbEnrollment'
import {
  hasListeningTcpPort,
  isAdbServerKillCommand
} from '../../../src/main/stores/platforms/superbird/adbDeviceParser'

const mocks = vi.hoisted(() => ({
  execFile: vi.fn(),
  generation: undefined as string | undefined,
  prepare: vi.fn(),
  ensure: vi.fn(),
  discover: vi.fn(),
  setting: vi.fn(),
  logger: vi.fn(),
  progress: { start: vi.fn(() => vi.fn()), complete: vi.fn(), error: vi.fn() }
}))
vi.mock('child_process', () => ({ execFile: mocks.execFile }))
vi.mock('@server/services/adbIsolation', () => ({
  ensureIsolatedAdbReady: mocks.ensure,
  getIsolatedAdbGeneration: () => mocks.generation,
  prepareIsolatedAdbBundle: mocks.prepare
}))
vi.mock('@server/services/usbEnrollment', () => ({ discoverDeskThingUsb: mocks.discover }))
vi.mock('@server/utils/get-platform', () => ({
  default: () => (process.platform === 'win32' ? 'win' : 'linux')
}))
vi.mock('@server/utils/logger', () => ({ default: { info: mocks.logger, error: mocks.logger } }))
vi.mock('@server/stores/storeProvider', () => ({
  storeProvider: { getStore: async () => ({ getSetting: mocks.setting }) }
}))
vi.mock('@server/services/events/progressBus', () => ({ progressBus: mocks.progress }))
vi.mock('@shared/types', () => ({ ProgressChannel: { ADB: 'adb' } }))

import { getAdbCommandTimeoutMs, handleAdbCommands } from '../../../src/main/handlers/adbHandler'

const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform')!
const originalResources = Object.getOwnPropertyDescriptor(process, 'resourcesPath')
const deskA = 'desk-A device product:spotify-car-thing model:Car_Thing device:evt transport_id:11'
const deskB = 'desk-B device product:spotify-car-thing model:Car_Thing device:evt transport_id:12'
const isolatedUsbDevice: UsbEnrollmentDevice = {
  serial: 'desk-offline',
  instanceId: 'USB\\VID_1D6B&PID_1014\\desk-offline',
  physicalInstanceId: 'USB\\VID_1D6B&PID_1014\\desk-offline',
  usbIdentity: 'VID_1D6B&PID_1014',
  status: 'OK',
  busReportedDeviceDescription: 'Superbird',
  registryGuids: ['{A3E947AF-6E98-4B0C-9D86-38D91B97E1C2}'],
  androidInterfaceActive: false,
  evoInterfaceActive: true,
  activeIsolationVerified: true,
  physicalReconnectRequired: false,
  identification: 'existing-evo-interface',
  canEnroll: true,
  rejectionReason: null
}
const recoveryReport = (devices = [isolatedUsbDevice]) => ({
  schemaVersion: 1,
  mode: 'Discover',
  success: true,
  nativeBackendOnly: true,
  devices
})
let inventory: string

beforeEach(() => {
  vi.clearAllMocks()
  mocks.generation = undefined
  mocks.ensure.mockResolvedValue(undefined)
  mocks.discover.mockResolvedValue(recoveryReport([]))
  mocks.prepare.mockResolvedValue({
    adbPath: 'C:\\EVO-Data\\adb\\version-id\\evo-adb.exe',
    execPath: 'C:\\EVO-Data\\adb\\version-id'
  })
  Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
  Object.defineProperty(process, 'resourcesPath', {
    configurable: true,
    value: 'C:\\EVO\\resources'
  })
  inventory = `List of devices attached\n${deskA}\n${deskB}\n`
  mocks.setting.mockImplementation(async (key) => (key === 'adb_blacklist' ? [] : true))
  mocks.execFile.mockImplementation((_executable, args, _options, callback) => {
    const output = args.includes('devices') ? inventory : 'ok\n'
    queueMicrotask(() => callback(null, output, ''))
    return { kill: vi.fn() }
  })
})

afterEach(() => {
  Object.defineProperty(process, 'platform', originalPlatform)
  if (originalResources) Object.defineProperty(process, 'resourcesPath', originalResources)
  else Reflect.deleteProperty(process, 'resourcesPath')
  vi.unstubAllEnvs()
})

describe('Windows isolated ADB handler', () => {
  it('ignores global ADB settings and inherited routing; every call uses private localhost5038', async () => {
    vi.stubEnv('ADB_SERVER_SOCKET', 'tcp:other:5037')
    vi.stubEnv('ADB_LIBUSB', '1')
    await handleAdbCommands('-s desk-A shell id')
    expect(mocks.ensure).toHaveBeenCalledOnce()
    expect(mocks.prepare).toHaveBeenCalledWith(expect.stringMatching(/resources[\\/]win$/))
    expect(mocks.setting).not.toHaveBeenCalledWith('adb_useGlobal')
    for (const [executable, args, options] of mocks.execFile.mock.calls) {
      expect(executable).toMatch(/evo-adb\.exe$/)
      expect(executable).toBe('C:\\EVO-Data\\adb\\version-id\\evo-adb.exe')
      expect(options.cwd).toBe('C:\\EVO-Data\\adb\\version-id')
      expect(args.slice(0, 4)).toEqual(['-H', '127.0.0.1', '-P', '5038'])
      expect(args).not.toContain('5037')
      expect(options.env.ADB_SERVER_SOCKET).toBeUndefined()
      expect(options.env.ADB_LIBUSB).toBe('0')
      expect(options.env.ADB_LOCAL_TRANSPORT_MAX_PORT).toBe('0')
      expect(options.windowsHide).toBe(true)
    }
  })
  it('reboots only the serial-selected DeskThing, then really kills the private server', async () => {
    await handleAdbCommands('-s desk-B kill-server')
    expect(mocks.execFile.mock.calls.map((call) => call[1].slice(4))).toEqual([
      ['devices', '-l'],
      ['-s', 'desk-B', 'shell', 'reboot'],
      ['kill-server']
    ])
  })
  it('lets only an explicit restart recover a frozen server immediately', async () => {
    await handleAdbCommands('devices -l')
    expect(mocks.ensure.mock.calls.at(-1)?.[1]).toMatchObject({ recoverNow: false })
    await handleAdbCommands('kill-server')
    expect(mocks.ensure.mock.calls.at(-1)?.[1]).toMatchObject({ recoverNow: true })
  })
  it('recognizes attached transport selector and honors blacklist', async () => {
    mocks.setting.mockImplementation(async (key) => (key === 'adb_blacklist' ? ['desk-A'] : true))
    await handleAdbCommands('-t11 kill-server')
    expect(mocks.execFile.mock.calls.map((call) => call[1].slice(4))).toEqual([
      ['devices', '-l'],
      ['kill-server']
    ])
  })
  it('recovers an empty private server without inventing a reboot target', async () => {
    inventory = 'List of devices attached\n'
    await handleAdbCommands('kill-server')
    expect(mocks.execFile.mock.calls.map((call) => call[1].slice(4))).toEqual([
      ['devices', '-l'],
      ['kill-server']
    ])
  })
  it('still stops only the private server after a failed DeskThing reboot and reports the failure', async () => {
    mocks.execFile.mockImplementation((_executable, args, _options, callback) => {
      queueMicrotask(() =>
        args.includes('reboot')
          ? callback(new Error('transport closed'), '', 'transport closed')
          : callback(null, args.includes('devices') ? inventory : '', '')
      )
      return { kill: vi.fn() }
    })
    await expect(handleAdbCommands('-s desk-A kill-server')).rejects.toThrow(
      /reboot requests failed/
    )
    expect(mocks.execFile.mock.calls.at(-1)?.[1]).toEqual([
      '-H',
      '127.0.0.1',
      '-P',
      '5038',
      'kill-server'
    ])
    expect(mocks.execFile.mock.calls.every((call) => !call[1].includes('5037'))).toBe(true)
  })
  it('does not send payloads or kill when a phone is on the private server', async () => {
    inventory += 'phone device product:shiba model:Pixel_8 transport_id:4\n'
    await expect(handleAdbCommands('kill-server')).rejects.toThrow(/unverified/)
    expect(mocks.execFile).toHaveBeenCalledOnce()
    expect(mocks.execFile.mock.calls[0][1].slice(4)).toEqual(['devices', '-l'])
  })
  it('recovers only the private server for a uniquely isolated offline DeskThing, without rebooting it', async () => {
    inventory = `${deskA}\ndesk-offline offline transport_id:13\n`
    mocks.discover.mockResolvedValue(recoveryReport())
    const result = await handleAdbCommands('kill-server')
    expect(result).toMatch(/server restarted.*1 offline.*could not receive a reboot/)
    expect(mocks.discover).toHaveBeenCalledOnce()
    expect(mocks.ensure).toHaveBeenCalledTimes(2)
    expect(mocks.execFile.mock.calls.map((call) => call[1].slice(4))).toEqual([
      ['devices', '-l'],
      ['-s', 'desk-A', 'shell', 'reboot'],
      ['kill-server']
    ])
    expect(mocks.execFile.mock.calls.every((call) => !call[1].includes('5037'))).toBe(true)
  })
  it('also requires fresh PnP evidence for an offline entry retaining exact model tokens', async () => {
    inventory = deskA.replace(' device ', ' offline ')
    await expect(handleAdbCommands('kill-server')).rejects.toThrow(/unverified/)
    expect(mocks.discover).toHaveBeenCalledOnce()
    expect(mocks.execFile).toHaveBeenCalledOnce()
  })
  it.each([
    { androidInterfaceActive: true },
    { evoInterfaceActive: false },
    { activeIsolationVerified: false },
    { physicalReconnectRequired: true },
    { registryGuids: ['{F72FE0D4-CBCB-407D-8814-9ED673D0DD6B}'] },
    { status: 'Error' },
    { rejectionReason: 'Ambiguous serial' },
    { physicalInstanceId: 'USB\\VID_1D6B&PID_1014\\other' }
  ])('refuses recovery without exclusive active PnP isolation: %j', async (invalid) => {
    inventory = 'desk-offline offline transport_id:13\n'
    mocks.discover.mockResolvedValue(recoveryReport([{ ...isolatedUsbDevice, ...invalid }]))
    await expect(handleAdbCommands('kill-server')).rejects.toThrow(/unverified/)
    expect(mocks.execFile).toHaveBeenCalledOnce()
    expect(mocks.ensure).toHaveBeenCalledOnce()
  })
  it.each(['device', 'unauthorized'])(
    'does not infer an unknown %s entry from PnP evidence',
    async (state) => {
      inventory = `desk-offline ${state} transport_id:13\n`
      mocks.discover.mockResolvedValue(recoveryReport())
      await expect(handleAdbCommands('kill-server')).rejects.toThrow(/unverified/)
      expect(mocks.execFile).toHaveBeenCalledOnce()
    }
  )
  it('refuses duplicate PnP serials and duplicate ADB serials', async () => {
    inventory = 'desk-offline offline transport_id:13\n'
    mocks.discover.mockResolvedValue(recoveryReport([isolatedUsbDevice, isolatedUsbDevice]))
    await expect(handleAdbCommands('kill-server')).rejects.toThrow(/unverified/)
    inventory += inventory
    mocks.discover.mockResolvedValue(recoveryReport())
    await expect(handleAdbCommands('kill-server')).rejects.toThrow(/duplicate/)
    expect(mocks.execFile.mock.calls.every((call) => call[1].includes('devices'))).toBe(true)
  })
  it('does not use offline recovery evidence for ordinary device commands', async () => {
    inventory = 'desk-offline offline transport_id:13\n'
    mocks.discover.mockResolvedValue(recoveryReport())
    await expect(handleAdbCommands('-s desk-offline shell id')).rejects.toThrow(/unverified/)
    expect(mocks.discover).not.toHaveBeenCalled()
    expect(mocks.execFile).toHaveBeenCalledOnce()
  })
  it('does not stop a server after USB discovery fails', async () => {
    inventory = 'desk-offline offline transport_id:13\n'
    mocks.discover.mockRejectedValueOnce(new Error('USB discovery unavailable'))
    await expect(handleAdbCommands('kill-server')).rejects.toThrow(/discovery unavailable/)
    expect(mocks.execFile).toHaveBeenCalledOnce()
  })
  it('reports a private restart failure instead of claiming offline recovery succeeded', async () => {
    inventory = 'desk-offline offline transport_id:13\n'
    mocks.discover.mockResolvedValue(recoveryReport())
    mocks.ensure
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('Private restart failed'))
    await expect(handleAdbCommands('kill-server')).rejects.toThrow(/Private restart failed/)
    expect(mocks.execFile.mock.calls.map((call) => call[1].slice(4))).toEqual([
      ['devices', '-l'],
      ['kill-server']
    ])
  })
  it('does not execute even discovery if private-server ownership verification fails', async () => {
    mocks.ensure.mockRejectedValueOnce(new Error('Foreign owner on 5038'))
    await expect(handleAdbCommands('devices -l')).rejects.toThrow(/Foreign owner/)
    expect(mocks.execFile).not.toHaveBeenCalled()
  })
  it('does not fall back to bundled/global ADB when preparing the private bundle fails', async () => {
    mocks.prepare.mockRejectedValueOnce(new Error('Invalid original ADB checksum'))
    await expect(handleAdbCommands('devices -l')).rejects.toThrow(/checksum/)
    expect(mocks.ensure).not.toHaveBeenCalled()
    expect(mocks.execFile).not.toHaveBeenCalled()
  })
  it.each([
    '-P5037 kill-server',
    '-s desk-A -Hremote shell id',
    '-Ltcp:5037 start-server',
    'connect phone:5555'
  ])('rejects a routing bypass before invoking readiness or ADB: %s', async (command) => {
    await expect(handleAdbCommands(command)).rejects.toThrow()
    expect(mocks.ensure).not.toHaveBeenCalled()
    expect(mocks.prepare).not.toHaveBeenCalled()
    expect(mocks.execFile).not.toHaveBeenCalled()
  })
  it('reuses a device list under one second old from the same server for the next command', async () => {
    mocks.generation = 'server-1'
    await handleAdbCommands('devices -l')
    await handleAdbCommands('-s desk-A shell cat /proc/net/tcp')
    expect(mocks.execFile.mock.calls.map((call) => call[1].slice(4))).toEqual([
      ['devices', '-l'],
      ['-s', 'desk-A', 'shell', 'cat', '/proc/net/tcp']
    ])
    // A restarted server must be listed again before anything is sent.
    mocks.generation = 'server-2'
    await handleAdbCommands('-s desk-A shell id')
    expect(mocks.execFile.mock.calls.slice(2).map((call) => call[1].slice(4))).toEqual([
      ['devices', '-l'],
      ['-s', 'desk-A', 'shell', 'id']
    ])
  })
  it('lists devices again once the reused list is a second old', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      mocks.generation = 'server-1'
      await handleAdbCommands('devices -l')
      vi.setSystemTime(Date.now() + 1_000)
      await handleAdbCommands('-s desk-A shell id')
      expect(mocks.execFile.mock.calls.map((call) => call[1].slice(4))).toEqual([
        ['devices', '-l'],
        ['devices', '-l'],
        ['-s', 'desk-A', 'shell', 'id']
      ])
    } finally {
      vi.useRealTimers()
    }
  })
  it('does not discover twice for devices -l', async () => {
    expect(await handleAdbCommands('devices -l')).toBe(inventory)
    expect(mocks.execFile).toHaveBeenCalledOnce()
  })
  it('uses readiness for start-server without an invalid -H start call', async () => {
    expect(await handleAdbCommands('start-server')).toMatch(/ready/)
    expect(mocks.ensure).toHaveBeenCalledOnce()
    expect(mocks.execFile.mock.calls.map((call) => call[1].slice(4))).toEqual([['devices', '-l']])
  })
  it('blocks explicit or implicit payloads to blacklisted devices', async () => {
    inventory = `${deskA}\n`
    mocks.setting.mockImplementation(async (key) => (key === 'adb_blacklist' ? ['desk-A'] : true))
    await expect(handleAdbCommands('-s desk-A shell id')).rejects.toThrow(/blacklisted/)
    await expect(handleAdbCommands('shell id')).rejects.toThrow(/Choose one/)
    expect(mocks.execFile.mock.calls.every((call) => call[1].includes('devices'))).toBe(true)
  })
  it('serializes private kill transactions so background polling cannot interleave the reboot and kill', async () => {
    await Promise.all([handleAdbCommands('-s desk-A kill-server'), handleAdbCommands('devices -l')])
    expect(mocks.execFile.mock.calls.map((call) => call[1].slice(4))).toEqual([
      ['devices', '-l'],
      ['-s', 'desk-A', 'shell', 'reboot'],
      ['kill-server'],
      ['devices', '-l']
    ])
  })
  it('retains non-Windows targeted reboot without killing a shared server', async () => {
    Object.defineProperty(process, 'platform', { configurable: true, value: 'linux' })
    inventory += 'phone device product:shiba model:Pixel_8 transport_id:4\n'
    await handleAdbCommands('-s desk-A kill-server')
    expect(mocks.ensure).not.toHaveBeenCalled()
    expect(mocks.prepare).not.toHaveBeenCalled()
    expect(mocks.execFile.mock.calls.map((call) => call[1])).toEqual([
      ['devices', '-l'],
      ['-s', 'desk-A', 'shell', 'reboot']
    ])
  })
  it('preserves short discovery and long transfer deadlines behind selectors', () => {
    expect(getAdbCommandTimeoutMs('-t11 devices -l')).toBe(8000)
    expect(getAdbCommandTimeoutMs('-s desk-A push "C:\\Some Dir\\client" /tmp')).toBe(180000)
    expect(getAdbCommandTimeoutMs('-s desk-A shell id')).toBe(30000)
  })
  it('keeps reverse and watchdog commands on a short deadline', () => {
    expect(getAdbCommandTimeoutMs('-s desk-A reverse tcp:8891 tcp:8891')).toBe(5000)
    expect(
      getAdbCommandTimeoutMs('-s desk-A shell "echo 123 > /var/run/deskthing_host_heartbeat"')
    ).toBe(5000)
    expect(
      getAdbCommandTimeoutMs('-s desk-A shell rm -f /var/run/deskthing_host_maintenance')
    ).toBe(5000)
  })
  it('allows a bounded staged firmware transaction to flush both slots', () => {
    const stage = '/tmp/evo-usb-isolation-12345678-1234-1234-1234-123456789abc'
    for (const action of ['check', 'install']) {
      expect(
        getAdbCommandTimeoutMs(`-s desk-A shell sh '${stage}/install.sh' ${action} '${stage}'`)
      ).toBe(180000)
    }
    expect(getAdbCommandTimeoutMs(`shell sh '${stage}/install.sh' install '/tmp/other'`)).toBe(
      30000
    )
    expect(getAdbCommandTimeoutMs(`shell sh '${stage}/install.sh' install '${stage}' extra`)).toBe(
      30000
    )
    expect(getAdbCommandTimeoutMs('shell sh /tmp/install.sh install /tmp')).toBe(30000)
  })
  it.each(['-s desk-A ', ''])(
    'uses the firmware deadline in the actual execution path with selector %s',
    async (selector) => {
      inventory = `${deskA}\n`
      const timer = vi.spyOn(globalThis, 'setTimeout')
      try {
        const stage = '/tmp/evo-usb-isolation-12345678-1234-1234-1234-123456789abc'
        await handleAdbCommands(`${selector}shell sh '${stage}/install.sh' install '${stage}'`)
        expect(timer.mock.calls.map((call) => call[1])).toEqual([8000, 180000])
      } finally {
        timer.mockRestore()
      }
    }
  )
})

describe('isAdbServerKillCommand', () => {
  it('recognizes a DeskThing-owned ADB server shutdown', () => {
    expect(isAdbServerKillCommand('kill-server')).toBe(true)
    expect(isAdbServerKillCommand('  KILL-SERVER  ')).toBe(true)
  })

  it('does not treat other ADB operations as a server shutdown', () => {
    expect(isAdbServerKillCommand('start-server')).toBe(false)
    expect(isAdbServerKillCommand('-s 0000TEST0001 shell reboot')).toBe(false)
  })
})

describe('hasListeningTcpPort', () => {
  const tcpTable = `  sl  local_address rem_address   st tx_queue rx_queue
   0: 0100007F:22BB 00000000:0000 0A 00000000:00000000
   1: 0100007F:13AD 0100007F:C001 01 00000000:00000000`

  it('detects the ADB reverse listener without using reverse --list', () => {
    expect(hasListeningTcpPort(tcpTable, 8891)).toBe(true)
  })

  it('ignores connected sockets and unrelated ports', () => {
    expect(hasListeningTcpPort(tcpTable, 8892)).toBe(false)
    expect(hasListeningTcpPort('0: 0100007F:22BB 0100007F:C001 01', 8891)).toBe(false)
  })
})
