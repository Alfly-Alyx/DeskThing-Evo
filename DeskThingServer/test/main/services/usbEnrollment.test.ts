import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const io = vi.hoisted(() => ({
  exec: vi.fn(),
  readFile: vi.fn(),
  mkdir: vi.fn(),
  lstat: vi.fn(),
  dialog: vi.fn(),
  notificationSupported: vi.fn(),
  notificationShow: vi.fn()
}))
vi.mock('electron', () => ({
  app: { isPackaged: false, getAppPath: () => 'C:/EVO', getPath: () => 'C:/User Data/EVO' },
  dialog: { showMessageBox: io.dialog },
  Notification: class {
    static isSupported = io.notificationSupported
    show = io.notificationShow
  }
}))
vi.mock('@server/utils/logger', () => ({ default: { info: vi.fn(), warn: vi.fn() } }))
vi.mock('node:fs', () => ({ existsSync: () => true }))
vi.mock('node:fs/promises', () => ({ readFile: io.readFile, mkdir: io.mkdir, lstat: io.lstat }))
vi.mock('node:child_process', () => ({
  execFile: Object.assign(vi.fn(), { [Symbol.for('nodejs.util.promisify.custom')]: io.exec })
}))

import {
  buildElevatedEnrollmentScript,
  assertEnrollmentReportCorrelation,
  canPrepareUsbDevice,
  discoverDeskThingUsb,
  enrollDeskThingUsb,
  isEnrollmentTimeout,
  parseUsbEnrollmentReport,
  quotePowerShellLiteral,
  readDeskThingUsbStatus,
  reconcilePendingUsbEnrollment,
  startUsbEnrollmentMonitor,
  stopUsbEnrollmentMonitor,
  UsbEnrollmentDevice,
  UsbEnrollmentMonitor,
  UsbEnrollmentMonitorDependencies,
  UsbEnrollmentReport
} from '../../../src/main/services/usbEnrollment'

const device = (serial = 'ANYNEW987'): UsbEnrollmentDevice => ({
  serial,
  instanceId: `USB\\VID_1D6B&PID_1014\\${serial}`,
  physicalInstanceId: `USB\\VID_1D6B&PID_1014\\${serial}`,
  usbIdentity: 'VID_1D6B&PID_1014',
  status: 'OK',
  busReportedDeviceDescription: 'Superbird',
  registryGuids: ['{F72FE0D4-CBCB-407D-8814-9ED673D0DD6B}'],
  androidInterfaceActive: true,
  evoInterfaceActive: false,
  activeIsolationVerified: false,
  physicalReconnectRequired: false,
  identification: 'shared-adb-exact',
  canEnroll: true,
  rejectionReason: null
})

const report = (devices: UsbEnrollmentDevice[] = [device()]): UsbEnrollmentReport => ({
  schemaVersion: 1,
  mode: 'Discover',
  success: true,
  nativeBackendOnly: true,
  changed: false,
  physicalReconnectRequired: false,
  sharedServer: { available: true, error: null },
  devices
})

describe('USB enrollment report and elevation arguments', () => {
  it('accepts any dynamically discovered supported serial', () => {
    expect(
      parseUsbEnrollmentReport(JSON.stringify(report([device('SECONDUNIT123')]))).devices?.[0]
        .serial
    ).toBe('SECONDUNIT123')
  })

  it('preserves native-only scope and helper failure details', () => {
    expect(
      parseUsbEnrollmentReport(
        JSON.stringify({
          schemaVersion: 1,
          mode: 'Enroll',
          success: false,
          nativeBackendOnly: true,
          manualRecoveryRequired: true,
          error: 'rollback refused'
        })
      ).manualRecoveryRequired
    ).toBe(true)
    expect(() =>
      parseUsbEnrollmentReport(JSON.stringify({ ...report(), nativeBackendOnly: false }))
    ).toThrow()
  })

  it.each([
    { ...device(), instanceId: 'USB\\ROOT_HUB30\\HUB' },
    { ...device(), serial: "SERIAL';Stop-Process" },
    { ...device(), physicalInstanceId: 'USB\\VID_18D1&PID_4EE7\\PHONE' },
    { ...device(), canEnroll: 'true' },
    { ...device(), registryGuids: [2] }
  ])('rejects malformed or out-of-scope device data', (candidate) => {
    expect(() =>
      parseUsbEnrollmentReport(JSON.stringify({ ...report(), devices: [candidate] }))
    ).toThrow()
  })

  it('quotes embedded apostrophes as data and rejects control characters', () => {
    expect(quotePowerShellLiteral("C:\\Users\\O'Brien\\EVO.ps1")).toBe(
      "'C:\\Users\\O''Brien\\EVO.ps1'"
    )
    expect(() => quotePowerShellLiteral('test\ncommand')).toThrow()
  })

  it('builds a hidden UAC request with a fully encoded inner command, never a restart', () => {
    const script = buildElevatedEnrollmentScript(
      "C:\\EVO's folder\\Enroll.ps1",
      device('DYNAMIC123'),
      'C:\\Data\\backup.json',
      'C:\\Data\\report.json',
      'C:\\Windows\\powershell.exe'
    )
    expect(script).toContain('-Verb RunAs -WindowStyle Hidden -Wait -PassThru')
    const encoded = script.match(/'-EncodedCommand','([A-Za-z0-9+/=]+)'/)?.[1]
    expect(encoded).toBeTruthy()
    const inner = Buffer.from(encoded!, 'base64').toString('utf16le')
    expect(inner).toContain("-DeviceSerial 'DYNAMIC123'")
    expect(inner).toContain("& 'C:\\EVO''s folder\\Enroll.ps1'")
    expect(inner).not.toMatch(/adb\.exe|kill-server|pnputil|reboot/i)
  })

  it('does not build an elevation command for an unverified unit', () => {
    expect(() =>
      buildElevatedEnrollmentScript(
        'C:\\EVO\\Enroll.ps1',
        { ...device(), identification: 'unverified', canEnroll: false },
        'C:\\Data\\b',
        'C:\\Data\\r',
        'C:\\Windows\\powershell.exe'
      )
    ).toThrow()
  })

  it('allows autonomous USB identity only for the exact supported firmware descriptors', () => {
    const usbDevice: UsbEnrollmentDevice = { ...device(), identification: 'usb-superbird-exact' }
    expect(canPrepareUsbDevice(usbDevice)).toBe(true)
    expect(
      canPrepareUsbDevice({ ...usbDevice, busReportedDeviceDescription: 'Superbird Clone' })
    ).toBe(false)
    expect(canPrepareUsbDevice({ ...usbDevice, usbIdentity: 'VID_18D1&PID_4E40' })).toBe(false)
    expect(
      canPrepareUsbDevice({ ...usbDevice, rejectionReason: 'conflicting-or-unready-adb-identity' })
    ).toBe(false)
  })

  it('requires the operation mode, selected serial/instance and exact recovery file to match', () => {
    const expected: UsbEnrollmentReport = {
      ...report(),
      mode: 'Enroll',
      backupPath: 'C:/Data/operation-backup.json'
    }
    expect(() =>
      assertEnrollmentReportCorrelation(expected, device(), 'C:/Data/operation-backup.json')
    ).not.toThrow()
    for (const candidate of [
      { ...expected, mode: 'Status' as const },
      { ...expected, backupPath: 'C:/Data/other-operation.json' },
      { ...expected, devices: [device('OTHERUNIT')] },
      { ...expected, devices: [{ ...device(), instanceId: 'USB\\VID_18D1&PID_4E40\\ANYNEW987' }] },
      { ...expected, devices: [] },
      { ...expected, devices: [device(), device()] },
      { ...expected, backupPath: undefined }
    ])
      expect(() =>
        assertEnrollmentReportCorrelation(candidate, device(), 'C:/Data/operation-backup.json')
      ).toThrow()
  })

  it('distinguishes a terminated/timed-out wrapper from a confirmed cancellation', () => {
    expect(isEnrollmentTimeout(Object.assign(new Error('timeout'), { killed: true }))).toBe(true)
    expect(isEnrollmentTimeout({ code: 'ETIMEDOUT' })).toBe(true)
    expect(isEnrollmentTimeout({ code: 1 })).toBe(false)
    expect(isEnrollmentTimeout(null)).toBe(false)
  })
})

describe('read-only USB diagnostics', () => {
  beforeEach(() => {
    io.exec.mockReset()
  })

  it('allows a bounded sixty-second read without any elevation or ADB command', async () => {
    io.exec.mockResolvedValue({ stdout: JSON.stringify(report()), stderr: '' })
    await expect(discoverDeskThingUsb()).resolves.toMatchObject({ success: true, mode: 'Discover' })
    expect(io.exec).toHaveBeenCalledOnce()
    expect(io.exec.mock.calls[0][2]).toMatchObject({ windowsHide: true, timeout: 60_000 })
    const script = Buffer.from(io.exec.mock.calls[0][1].at(-1), 'base64').toString('utf16le')
    expect(script).toContain("$ProgressPreference='SilentlyContinue'")
    expect(script).toContain('-Mode Discover')
    expect(script).not.toMatch(/RunAs|-Mode Enroll|Start-Process|adb\.exe|kill-server/)
  })

  it('keeps process evidence but removes the encoded command, paths and raw CLIXML', async () => {
    io.exec.mockRejectedValue(
      Object.assign(new Error('Command failed: powershell.exe -EncodedCommand PRIVATE'), {
        killed: true,
        code: 'ETIMEDOUT',
        signal: 'SIGTERM',
        stderr: '#< CLIXML\n<secret>PRIVATE</secret>'
      })
    )
    const failure = await discoverDeskThingUsb().catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(Error)
    const message = (failure as Error).message
    expect(message).toContain('code=ETIMEDOUT, killed=true, signal=SIGTERM')
    expect(message).toContain('timeoutMs=60000, stderrFormat=CLIXML')
    expect(message).not.toMatch(/PRIVATE|EncodedCommand|powershell\.exe|<secret>/)
    expect(io.exec).toHaveBeenCalledOnce()
  })

  it('does not invent a timeout when the original error omitted process metadata', async () => {
    io.exec.mockRejectedValue(new Error('Command failed: PRIVATE\n#< CLIXML'))
    await expect(discoverDeskThingUsb()).rejects.toThrow(
      'code=unknown, killed=unknown, signal=unknown'
    )
  })

  it('rejects invalid JSON and mismatched status identities without accepting cached state', async () => {
    io.exec.mockResolvedValueOnce({ stdout: '<CLIXML>PRIVATE</CLIXML>' })
    await expect(discoverDeskThingUsb()).rejects.toThrow('résultat indisponible ou invalide')
    io.exec.mockResolvedValueOnce({
      stdout: JSON.stringify({ ...report([device('OTHERUNIT')]), mode: 'Status' })
    })
    await expect(readDeskThingUsbStatus(device())).rejects.toThrow('lecture seule Status')
    expect(io.exec).toHaveBeenCalledTimes(2)
  })

  it('preserves a valid failure report even if PowerShell exits nonzero', async () => {
    io.exec.mockRejectedValue(
      Object.assign(new Error('Command failed: PRIVATE'), {
        code: 1,
        stdout: JSON.stringify({ ...report(), success: false, error: 'No valid identity' })
      })
    )
    await expect(discoverDeskThingUsb()).resolves.toMatchObject({
      success: false,
      error: 'No valid identity'
    })
  })
})

describe('elevated operation completion and uncertain outcomes', () => {
  let selected: UsbEnrollmentDevice
  let backupPath = ''
  let mode: 'success' | 'timeout' | 'unrelated-report' = 'success'
  let reportAvailable = true

  beforeEach(() => {
    io.exec.mockReset()
    io.readFile.mockReset()
    io.mkdir.mockResolvedValue(undefined)
    io.lstat.mockResolvedValue({ isFile: () => true, isSymbolicLink: () => false })
    backupPath = ''
    mode = 'success'
    reportAvailable = true
    io.exec.mockImplementation(async (_executable: string, args: string[]) => {
      const script = Buffer.from(args.at(-1)!, 'base64').toString('utf16le')
      if (script.includes('Start-Process')) {
        const inner64 = script.match(/'-EncodedCommand','([A-Za-z0-9+/=]+)'/)![1]
        const inner = Buffer.from(inner64, 'base64').toString('utf16le')
        backupPath = inner.match(/-BackupPath '([^']+)'/)![1]
        if (mode === 'timeout')
          throw Object.assign(new Error('wrapper timed out'), { killed: true, signal: 'SIGTERM' })
        return { stdout: '', stderr: '' }
      }
      expect(script).toContain('-Mode Status')
      expect(script).not.toMatch(/RunAs|Set-ItemProperty|New-ItemProperty|kill-server/)
      return { stdout: JSON.stringify({ ...report([selected]), mode: 'Status' }), stderr: '' }
    })
    io.readFile.mockImplementation(async () => {
      if (!reportAvailable) throw Object.assign(new Error('report absent'), { code: 'ENOENT' })
      const reportedDevice = mode === 'unrelated-report' ? device('UNRELATEDRESULT') : selected
      return JSON.stringify({
        ...report([reportedDevice]),
        mode: 'Enroll',
        backupPath,
        changed: true,
        physicalReconnectRequired: true
      })
    })
  })

  it('accepts a correlated final report without additional Windows or status requests', async () => {
    selected = device('REPORTSUCCESS')
    await expect(enrollDeskThingUsb(selected)).resolves.toMatchObject({
      success: true,
      mode: 'Enroll',
      backupPath: expect.any(String)
    })
    expect(io.exec).toHaveBeenCalledOnce()
    await expect(reconcilePendingUsbEnrollment(selected)).resolves.toBeUndefined()
  })

  it('checks Status read-only after timeout and refuses to launch another UAC while pending', async () => {
    selected = device('REPORTTIMEOUT')
    mode = 'timeout'
    reportAvailable = false
    await expect(enrollDeskThingUsb(selected)).rejects.toThrow(
      'La demande Windows peut encore être en cours'
    )
    expect(io.exec).toHaveBeenCalledTimes(2)
    await expect(reconcilePendingUsbEnrollment(selected)).resolves.toEqual({ pending: true })
    await expect(enrollDeskThingUsb(selected)).rejects.toThrow(
      'ne la relancera pas pendant cette session'
    )
    expect(io.exec).toHaveBeenCalledTimes(2)
    reportAvailable = true
    await expect(reconcilePendingUsbEnrollment(selected)).resolves.toMatchObject({
      pending: false,
      report: { success: true }
    })
    expect(io.exec).toHaveBeenCalledTimes(2)
  })

  it('does not accept a result belonging to another DeskThing even if the process exited successfully', async () => {
    selected = device('WRONGREPORTTARGET')
    mode = 'unrelated-report'
    await expect(enrollDeskThingUsb(selected)).rejects.toThrow(
      'ne considère pas l’opération comme annulée'
    )
    expect(io.exec).toHaveBeenCalledTimes(2)
    await expect(reconcilePendingUsbEnrollment(selected)).resolves.toEqual({ pending: true })
    mode = 'success'
    await expect(reconcilePendingUsbEnrollment(selected)).resolves.toMatchObject({ pending: false })
  })

  it('accepts a completed correlated report even when the wrapper itself timed out', async () => {
    selected = device('COMPLETEDAFTERTIMEOUT')
    mode = 'timeout'
    await expect(enrollDeskThingUsb(selected)).resolves.toMatchObject({
      success: true,
      mode: 'Enroll'
    })
    expect(io.exec).toHaveBeenCalledOnce()
  })
})

describe('background USB enrollment monitor', () => {
  let dependencies: UsbEnrollmentMonitorDependencies
  let monitor: UsbEnrollmentMonitor

  beforeEach(() => {
    vi.useFakeTimers()
    dependencies = {
      discover: vi.fn().mockResolvedValue(report()),
      enroll: vi.fn().mockResolvedValue({
        ...report(),
        mode: 'Enroll',
        changed: true,
        physicalReconnectRequired: true
      }),
      confirm: vi.fn().mockResolvedValue(true),
      notify: vi.fn().mockResolvedValue(undefined),
      log: vi.fn()
    }
    monitor = new UsbEnrollmentMonitor(dependencies)
  })

  afterEach(() => {
    monitor.stop()
    vi.useRealTimers()
  })

  const flush = async (): Promise<void> => {
    await vi.advanceTimersByTimeAsync(0)
  }

  it('asks once, enrolls only the selected DeskThing, then requests only its physical reconnect', async () => {
    monitor.start()
    await flush()
    expect(dependencies.confirm).toHaveBeenCalledOnce()
    expect(dependencies.enroll).toHaveBeenCalledExactlyOnceWith(device())
    expect(dependencies.notify).toHaveBeenCalledExactlyOnceWith(
      'reconnect',
      expect.any(String),
      expect.stringContaining('uniquement le DeskThing')
    )
    await vi.advanceTimersByTimeAsync(90_000)
    expect(dependencies.confirm).toHaveBeenCalledOnce()
    expect(dependencies.enroll).toHaveBeenCalledOnce()
    expect(dependencies.notify).toHaveBeenCalledOnce()
  })

  it('does not mutate when the user postpones setup, even after multiple scans', async () => {
    vi.mocked(dependencies.confirm).mockResolvedValue(false)
    monitor.start()
    await vi.advanceTimersByTimeAsync(90_000)
    expect(dependencies.confirm).toHaveBeenCalledOnce()
    expect(dependencies.enroll).not.toHaveBeenCalled()
  })

  it('discovers multiple independent DeskThings without a hardcoded serial', async () => {
    vi.mocked(dependencies.discover).mockResolvedValue(
      report([device('FIRSTUNIT'), device('SECONDUNIT')])
    )
    monitor.start()
    await flush()
    expect(dependencies.enroll).toHaveBeenCalledTimes(2)
    expect(dependencies.enroll).toHaveBeenNthCalledWith(1, device('FIRSTUNIT'))
    expect(dependencies.enroll).toHaveBeenNthCalledWith(2, device('SECONDUNIT'))
  })

  it('does not enroll an unidentified candidate when 5037 is absent', async () => {
    vi.mocked(dependencies.discover).mockResolvedValue({
      ...report([
        {
          ...device(),
          canEnroll: false,
          identification: 'unverified',
          rejectionReason: 'exact-adb-identification-required'
        }
      ]),
      sharedServer: { available: false, error: 'absent' }
    })
    monitor.start()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(dependencies.confirm).not.toHaveBeenCalled()
    expect(dependencies.enroll).not.toHaveBeenCalled()
    expect(dependencies.notify).toHaveBeenCalledExactlyOnceWith(
      'unverified',
      expect.any(String),
      expect.stringContaining('EVO ne démarre ni ne redémarre le serveur partagé')
    )
  })

  it('can enroll the exact USB Superbird identity on a fresh PC without any shared server', async () => {
    const usbDevice: UsbEnrollmentDevice = { ...device(), identification: 'usb-superbird-exact' }
    vi.mocked(dependencies.discover).mockResolvedValue({
      ...report([usbDevice]),
      sharedServer: { available: false, error: 'absent' }
    })
    monitor.start()
    await flush()
    expect(dependencies.confirm).toHaveBeenCalledExactlyOnceWith(usbDevice)
    expect(dependencies.enroll).toHaveBeenCalledExactlyOnceWith(usbDevice)
    expect(dependencies.notify).toHaveBeenCalledExactlyOnceWith(
      'reconnect',
      expect.any(String),
      expect.any(String)
    )
  })

  it('does not ask again for an already enrolled unit after reinstall', async () => {
    vi.mocked(dependencies.discover).mockResolvedValue(
      report([
        {
          ...device(),
          identification: 'existing-evo-interface',
          canEnroll: false,
          activeIsolationVerified: true,
          androidInterfaceActive: false,
          evoInterfaceActive: true
        }
      ])
    )
    monitor.start()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(dependencies.confirm).not.toHaveBeenCalled()
    expect(dependencies.enroll).not.toHaveBeenCalled()
    expect(dependencies.notify).not.toHaveBeenCalled()
  })

  it('distinguishes a configured GUID from an actually active private interface', async () => {
    vi.mocked(dependencies.discover).mockResolvedValue(
      report([{ ...device(), canEnroll: false, physicalReconnectRequired: true }])
    )
    monitor.start()
    await flush()
    expect(dependencies.notify).toHaveBeenCalledWith(
      'reconnect',
      expect.any(String),
      expect.any(String)
    )
    vi.mocked(dependencies.discover).mockResolvedValue(
      report([
        {
          ...device(),
          canEnroll: false,
          activeIsolationVerified: true,
          androidInterfaceActive: false,
          evoInterfaceActive: true
        }
      ])
    )
    await vi.advanceTimersByTimeAsync(30_000)
    expect(dependencies.notify).toHaveBeenLastCalledWith(
      'ready',
      expect.any(String),
      expect.any(String)
    )
    expect(dependencies.enroll).not.toHaveBeenCalled()
  })

  it('keeps scans single-flight', async () => {
    let resolve: (result: UsbEnrollmentReport) => void = () => {}
    vi.mocked(dependencies.discover).mockReturnValue(
      new Promise((done) => {
        resolve = done
      })
    )
    monitor.start()
    await vi.advanceTimersByTimeAsync(90_000)
    expect(dependencies.discover).toHaveBeenCalledOnce()
    resolve(report([]))
    await flush()
    await vi.advanceTimersByTimeAsync(30_000)
    expect(dependencies.discover).toHaveBeenCalledTimes(2)
  })

  it('does not elevate after shutdown while waiting on the consent dialog', async () => {
    let resolve: (accepted: boolean) => void = () => {}
    vi.mocked(dependencies.confirm).mockReturnValue(
      new Promise((done) => {
        resolve = done
      })
    )
    monitor.start()
    await flush()
    monitor.stop()
    resolve(true)
    await flush()
    expect(dependencies.enroll).not.toHaveBeenCalled()
  })

  it('reports a failed enrollment once and never automatically repeats UAC', async () => {
    vi.mocked(dependencies.enroll).mockResolvedValue({
      schemaVersion: 1,
      mode: 'Enroll',
      nativeBackendOnly: true,
      success: false,
      error: 'Write failed',
      rollbackSucceeded: true
    })
    monitor.start()
    await vi.advanceTimersByTimeAsync(90_000)
    expect(dependencies.enroll).toHaveBeenCalledOnce()
    expect(dependencies.notify).toHaveBeenCalledExactlyOnceWith(
      'error',
      expect.any(String),
      expect.stringContaining('Le réglage précédent a été restauré.')
    )
  })

  it('does not spam unchanged diagnostic errors', async () => {
    vi.mocked(dependencies.discover).mockResolvedValue({
      schemaVersion: 1,
      mode: 'Discover',
      nativeBackendOnly: true,
      success: false,
      error: 'Read failed'
    })
    monitor.start()
    await vi.advanceTimersByTimeAsync(90_000)
    expect(dependencies.notify).toHaveBeenCalledExactlyOnceWith(
      'diagnostic',
      expect.any(String),
      expect.any(String)
    )
    expect(dependencies.log).toHaveBeenCalledTimes(3)
    expect(dependencies.confirm).not.toHaveBeenCalled()
    expect(dependencies.enroll).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(299_999)
    expect(dependencies.discover).toHaveBeenCalledTimes(3)
    await vi.advanceTimersByTimeAsync(1)
    expect(dependencies.discover).toHaveBeenCalledTimes(4)
    expect(dependencies.notify).toHaveBeenCalledOnce()
  })

  it('does not escalate a failed nonmodal diagnostic notification into a preparation error', async () => {
    vi.mocked(dependencies.discover).mockRejectedValue(new Error('Unavailable'))
    vi.mocked(dependencies.notify).mockRejectedValue(new Error('Dialog closed'))
    monitor.start()
    await vi.advanceTimersByTimeAsync(90_000)
    expect(dependencies.log).toHaveBeenCalledTimes(4)
    expect(dependencies.notify).toHaveBeenCalledExactlyOnceWith(
      'diagnostic',
      expect.any(String),
      expect.any(String)
    )
  })

  it('silently retries a transient scan error and trusts only the next validated report', async () => {
    vi.mocked(dependencies.discover)
      .mockRejectedValueOnce(new Error('Command failed: PRIVATE'))
      .mockResolvedValue(report([{ ...device(), activeIsolationVerified: true, canEnroll: false }]))
    monitor.start()
    await flush()
    expect(dependencies.notify).not.toHaveBeenCalled()
    expect(dependencies.confirm).not.toHaveBeenCalled()
    expect(dependencies.enroll).not.toHaveBeenCalled()
    expect(vi.mocked(dependencies.log).mock.calls[0][1]).not.toHaveProperty(
      'message',
      expect.stringContaining('PRIVATE')
    )
    await vi.advanceTimersByTimeAsync(30_000)
    expect(dependencies.discover).toHaveBeenCalledTimes(2)
    expect(dependencies.notify).not.toHaveBeenCalled()
    expect(dependencies.confirm).not.toHaveBeenCalled()
    expect(dependencies.enroll).not.toHaveBeenCalled()
  })

  it('never uses candidate data accompanying a failed Discover report to authorize enrollment', async () => {
    vi.mocked(dependencies.discover).mockResolvedValue({ ...report(), success: false })
    monitor.start()
    await vi.advanceTimersByTimeAsync(90_000)
    expect(dependencies.confirm).not.toHaveBeenCalled()
    expect(dependencies.enroll).not.toHaveBeenCalled()
  })

  it('does not announce a diagnostic failure that completes after monitor shutdown', async () => {
    let rejectScan!: (error: Error) => void
    vi.mocked(dependencies.discover).mockReturnValue(
      new Promise((_resolve, reject) => {
        rejectScan = reject
      })
    )
    monitor.start()
    monitor.stop()
    rejectScan(new Error('Command failed: PRIVATE'))
    await flush()
    expect(dependencies.log).not.toHaveBeenCalled()
    expect(dependencies.notify).not.toHaveBeenCalled()
  })

  it('does not repeat UAC or request a physical reconnect while the elevated result is uncertain', async () => {
    vi.mocked(dependencies.discover).mockResolvedValue(
      report([{ ...device(), canEnroll: false, physicalReconnectRequired: true }])
    )
    dependencies.reconcilePending = vi.fn().mockResolvedValue({ pending: true })
    monitor.start()
    await vi.advanceTimersByTimeAsync(90_000)
    expect(dependencies.confirm).not.toHaveBeenCalled()
    expect(dependencies.enroll).not.toHaveBeenCalled()
    expect(dependencies.notify).not.toHaveBeenCalled()
    vi.mocked(dependencies.reconcilePending).mockResolvedValue({
      pending: false,
      report: { ...report(), mode: 'Enroll', physicalReconnectRequired: true }
    })
    await vi.advanceTimersByTimeAsync(30_000)
    expect(dependencies.notify).toHaveBeenCalledExactlyOnceWith(
      'reconnect',
      expect.any(String),
      expect.any(String)
    )
    expect(dependencies.enroll).not.toHaveBeenCalled()
  })
})

describe('background diagnostic notification policy', () => {
  const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform')!
  beforeEach(() => {
    vi.useFakeTimers()
    Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
    io.exec.mockReset().mockRejectedValue(new Error('Command failed: PRIVATE'))
    io.dialog.mockReset()
    io.notificationShow.mockReset()
    io.notificationSupported.mockReset().mockReturnValue(false)
  })
  afterEach(() => {
    stopUsbEnrollmentMonitor()
    Object.defineProperty(process, 'platform', originalPlatform)
    vi.useRealTimers()
  })

  it('never falls back to a modal preparation popup when notifications are unsupported', async () => {
    startUsbEnrollmentMonitor()
    await vi.advanceTimersByTimeAsync(90_000)
    expect(io.exec).toHaveBeenCalledTimes(3)
    expect(io.dialog).not.toHaveBeenCalled()
    expect(io.notificationShow).not.toHaveBeenCalled()
  })

  it('uses one nonmodal notification only after the bounded retry sequence', async () => {
    io.notificationSupported.mockReturnValue(true)
    startUsbEnrollmentMonitor()
    await vi.advanceTimersByTimeAsync(30_000)
    expect(io.notificationShow).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(io.notificationShow).toHaveBeenCalledOnce()
    expect(io.dialog).not.toHaveBeenCalled()
  })
})
