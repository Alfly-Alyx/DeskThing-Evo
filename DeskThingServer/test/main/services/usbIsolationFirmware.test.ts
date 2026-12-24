import { beforeEach, describe, expect, it, vi } from 'vitest'
vi.mock('electron', () => ({ dialog: { showMessageBox: vi.fn() } }))
vi.mock('@server/utils/resourcePath', () => ({ getResourcesPath: (...parts: string[]) => [process.cwd(), 'resources', ...parts].join('/') }))
vi.mock('@server/utils/logger', () => ({ default: { info: vi.fn(), warn: vi.fn() } }))
vi.mock('@server/services/usbEnrollment', () => ({ discoverDeskThingUsb: vi.fn() }))

import {
  buildUsbFirmwareInspectionCommand,
  assertFirmwareBundleManifest,
  loadUsbFirmwareBundle,
  classifyUsbFirmware,
  SUPPORTED_DEVICE_ADBD_HASH,
  USB_FIRMWARE_PROFILE,
  UsbFirmwareBundle,
  UsbFirmwarePreparationDependencies,
  UsbIsolationFirmwarePreparation
} from '../../../src/main/services/adb/usbIsolationFirmware'

const serial = 'ANYNEWUNIT123'
const root = '/usr/lib/deskthing-evo/usb-isolation'
const init = '/etc/init.d/S49usbgadget'
const bundle: UsbFirmwareBundle = {
  files: ['install.sh', 'install-slot.sh', 'launch-adbd.sh', 'libevo_ffs_descriptor.so', 'profile', 'manifest.sha256', 'S49usbgadget'].map((name) => ({
    name, localPath: `C:/EVO resources/${name}`, sha256: 'a'.repeat(64)
  })),
  installedHashes: {
    '/usr/bin/adbd': SUPPORTED_DEVICE_ADBD_HASH,
    [init]: '1'.repeat(64),
    [`${root}/launch-adbd.sh`]: '2'.repeat(64),
    [`${root}/libevo_ffs_descriptor.so`]: '3'.repeat(64)
  },
  attestationHashes: { manifest: '4'.repeat(64), engine: '5'.repeat(64), installer: '6'.repeat(64) }
}

function inspection(installed = false, active = false, bothSlots = installed): string {
  return [
    'EVO_USB_FIRMWARE_V1',
    ...(installed ? Object.entries(bundle.installedHashes) : [['/usr/bin/adbd', SUPPORTED_DEVICE_ADBD_HASH]])
      .map(([file, hash]) => `${hash}  ${file}`),
    `EVO_PROFILE_EXISTS=${installed ? '1' : '0'}`,
    `EVO_PROFILE=${installed ? USB_FIRMWARE_PROFILE : ''}`,
    'EVO_BOTH_SLOTS_BEGIN',
    ...(bothSlots ? [
      USB_FIRMWARE_PROFILE, `system_a=${bundle.installedHashes[init]}`, `system_b=${bundle.installedHashes[init]}`,
      `manifest=${bundle.attestationHashes.manifest}`, `engine=${bundle.attestationHashes.engine}`,
      `installer=${bundle.attestationHashes.installer}`
    ] : []),
    'EVO_BOTH_SLOTS_END',
    'EVO_VENDOR=0x1d6b', 'EVO_PRODUCT=0x1014',
    `EVO_REVISION=${active ? '0x0101' : '0x0100'}`,
    'EVO_DEVICE_CLASS=0xff', `EVO_OS_DESCRIPTORS=${active ? '1' : '0'}`
  ].join('\n')
}

describe('USB firmware read-only capability inspection', () => {
  it('loads the real packaged resource bytes and verifies their manifest without executing them', async () => {
    const packaged = await loadUsbFirmwareBundle()
    expect(packaged.files).toHaveLength(7)
    expect(packaged.installedHashes['/usr/bin/adbd']).toBe(SUPPORTED_DEVICE_ADBD_HASH)
    expect(Object.keys(packaged.installedHashes)).toHaveLength(4)
  })
  it('requires the manifest to name and hash exactly the four deployed components', () => {
    const names = ['launch-adbd.sh', 'libevo_ffs_descriptor.so', 'profile', 'S49usbgadget']
    const manifest = names.map((name) => `${'a'.repeat(64)}  ${name}`).join('\n') + '\n'
    expect(() => assertFirmwareBundleManifest(manifest, bundle.files)).not.toThrow()
    for (const invalid of [
      manifest.replace('launch-adbd.sh', '../launch-adbd.sh'),
      manifest.replace('launch-adbd.sh', 'profile'),
      manifest.replace('a'.repeat(64), 'b'.repeat(64)),
      manifest + `${'a'.repeat(64)}  install.sh\n`,
      manifest.split('\n').slice(1).join('\n')
    ]) expect(() => assertFirmwareBundleManifest(invalid, bundle.files)).toThrow()
  })
  it('keeps a DeskThing prepared by the previous engine recognised as prepared, with the real bundle', async () => {
    const packaged = await loadUsbFirmwareBundle()
    const init = Object.keys(packaged.installedHashes).find((file) => file.endsWith('S49usbgadget'))!
    const device = (engine: string, installer: string): string => [
      'EVO_USB_FIRMWARE_V1',
      ...Object.entries(packaged.installedHashes).map(([file, hash]) => `${hash}  ${file}`),
      'EVO_VENDOR=0x1d6b', 'EVO_PRODUCT=0x1014', 'EVO_PROFILE_EXISTS=1', `EVO_PROFILE=${USB_FIRMWARE_PROFILE}`,
      'EVO_BOTH_SLOTS_BEGIN', USB_FIRMWARE_PROFILE, `system_a=${packaged.installedHashes[init]}`, `system_b=${packaged.installedHashes[init]}`,
      `manifest=${packaged.attestationHashes.manifest}`, `engine=${engine}`, `installer=${installer}`, 'EVO_BOTH_SLOTS_END',
      'EVO_REVISION=0x0101', 'EVO_DEVICE_CLASS=0xff', 'EVO_OS_DESCRIPTORS=1'
    ].join('\n')
    // Exactly what the DeskThing prepared by release 0.13.64 reports.
    expect(classifyUsbFirmware(device('827f986addd43c025ba12f52d376c53c56bab5a6e0002d4723b1e140b8d6540b', '2ec1cef25dde373291d287b25b3927ba85e2b02e0f59ab2cbc01fcaf4cb8cb68'), packaged)).toBe('installed-active')
    expect(classifyUsbFirmware(device(packaged.attestationHashes.engine, packaged.attestationHashes.installer), packaged)).toBe('installed-active')
    expect(classifyUsbFirmware(device('827f986addd43c025ba12f52d376c53c56bab5a6e0002d4723b1e140b8d6540b', '9'.repeat(64)), packaged)).toBe('supported-partial-preparation')
  })
  it('only reads fixed files and never runs an installed script or mutates USB state', () => {
    const command = buildUsbFirmwareInspectionCommand()
    expect(command).toContain('sha256sum')
    expect(command).toContain('/usr/bin/adbd')
    expect(command).not.toMatch(/(?:^|[ ;])(?:mount|rm|mkdir|kill|reboot|chmod|sh) /)
    expect(command).not.toContain(' > ')
    expect(command).not.toContain('install.sh')
  })
  it('recognizes supported but unprepared, installed-pending and installed-active separately', () => {
    expect(classifyUsbFirmware(inspection(), bundle)).toBe('supported-unprepared')
    expect(classifyUsbFirmware(inspection(true), bundle)).toBe('installed-pending-reboot')
    expect(classifyUsbFirmware(inspection(true, true), bundle)).toBe('installed-active')
    expect(classifyUsbFirmware(inspection(true, true, false), bundle)).toBe('supported-partial-preparation')
    expect(classifyUsbFirmware(inspection(true, true).replace(`installer=${bundle.attestationHashes.installer}`, `installer=${'9'.repeat(64)}`), bundle)).toBe('supported-partial-preparation')
  })
  it.each([
    inspection().replace(SUPPORTED_DEVICE_ADBD_HASH, 'b'.repeat(64)),
    inspection().replace('EVO_VENDOR=0x1d6b', 'EVO_VENDOR=0x18d1'),
    inspection().replace('EVO_PRODUCT=0x1014', 'EVO_PRODUCT=0x4ee7'),
    inspection().replace('EVO_USB_FIRMWARE_V1', ''),
    inspection() + '\nEVO_VENDOR=0x1d6b',
    inspection(true).replace(USB_FIRMWARE_PROFILE, 'unknown-future-profile'),
    inspection(true).replace('1'.repeat(64), 'a'.repeat(64)),
    inspection(true) + `\n${SUPPORTED_DEVICE_ADBD_HASH}  /usr/bin/adbd`,
    inspection(true).replace(`EVO_PROFILE=${USB_FIRMWARE_PROFILE}`, 'EVO_PROFILE=')
  ])('refuses an unrecognized, malformed or conflicting firmware profile', (response) => {
    expect(classifyUsbFirmware(response, bundle)).toBe('unsupported')
  })
})

describe('opt-in persistent firmware preparation', () => {
  let dependencies: UsbFirmwarePreparationDependencies
  let preparation: UsbIsolationFirmwarePreparation
  let sendCommand: ReturnType<typeof vi.fn>
  let installed: boolean
  let now: number

  beforeEach(() => {
    installed = false
    now = 0
    dependencies = {
      loadBundle: vi.fn().mockResolvedValue(bundle),
      verifyUsbDevice: vi.fn().mockResolvedValue(true),
      confirm: vi.fn().mockResolvedValue('install-only'),
      notify: vi.fn().mockResolvedValue(undefined),
      log: vi.fn(),
      stageId: () => '01234567-89ab-cdef-0123-456789abcdef',
      now: () => now
    }
    preparation = new UsbIsolationFirmwarePreparation(dependencies)
    sendCommand = vi.fn().mockImplementation(async (command: string) => {
      if (command === buildUsbFirmwareInspectionCommand()) return inspection(installed)
      if (command.includes("' check '")) return 'EVO_USB_ISOLATION_SUPPORTED\n'
      if (command.includes("' install '")) { installed = true; return 'EVO_USB_ISOLATION_INSTALLED\n' }
      return ''
    })
  })

  it('performs no ADB reads or writes for a non-USB/ambiguous candidate', async () => {
    vi.mocked(dependencies.verifyUsbDevice).mockResolvedValue(false)
    await preparation.inspectAndOffer({ sendCommand }, serial)
    expect(sendCommand).not.toHaveBeenCalled()
    expect(dependencies.confirm).not.toHaveBeenCalled()
  })
  it('defers a failed initial Windows discovery without a modal or leaking its command', async () => {
    const failure = Object.assign(new Error('Command failed: powershell.exe -EncodedCommand PRIVATE_PAYLOAD'), {
      code: 'ETIMEDOUT', killed: true, signal: 'SIGTERM', elapsedMs: 10_123, timeoutMs: 10_000
    })
    vi.mocked(dependencies.verifyUsbDevice).mockRejectedValueOnce(failure)
    installed = true
    await preparation.inspectAndOffer({ sendCommand }, serial)
    expect(dependencies.loadBundle).not.toHaveBeenCalled()
    expect(sendCommand).not.toHaveBeenCalled()
    expect(dependencies.notify).not.toHaveBeenCalled()
    expect(dependencies.confirm).not.toHaveBeenCalled()
    const logged = JSON.stringify(vi.mocked(dependencies.log).mock.calls)
    expect(logged).toContain('identification Windows')
    expect(logged).toContain('code=ETIMEDOUT, killed=true, signal=SIGTERM')
    expect(logged).toContain('elapsedMs=10123, timeoutMs=10000')
    expect(logged).not.toMatch(/powershell|EncodedCommand|PRIVATE_PAYLOAD/)
    now = 9_999
    await preparation.inspectAndOffer({ sendCommand }, serial)
    expect(dependencies.verifyUsbDevice).toHaveBeenCalledOnce()
    now = 10_000
    await preparation.inspectAndOffer({ sendCommand }, serial)
    expect(dependencies.verifyUsbDevice).toHaveBeenCalledTimes(2)
    expect(sendCommand).toHaveBeenCalledExactlyOnceWith(buildUsbFirmwareInspectionCommand(), serial)
    expect(dependencies.notify).not.toHaveBeenCalled()
    expect(dependencies.confirm).not.toHaveBeenCalled()
    expect(dependencies.log).toHaveBeenLastCalledWith(expect.stringContaining('déjà vérifiée'))
  })
  it('rechecks an initially unavailable ADB device with fresh identity and only read-only commands', async () => {
    installed = true
    sendCommand.mockRejectedValueOnce(new Error('The selected device is unavailable, unverified or blacklisted'))
    await preparation.inspectAndOffer({ sendCommand }, serial)
    expect(dependencies.notify).not.toHaveBeenCalled()
    expect(dependencies.log).toHaveBeenLastCalledWith(expect.stringContaining('device-unavailable-or-refused'))
    now = 10_000
    await preparation.inspectAndOffer({ sendCommand }, serial)
    expect(dependencies.verifyUsbDevice).toHaveBeenCalledTimes(2)
    expect(sendCommand.mock.calls).toEqual([
      [buildUsbFirmwareInspectionCommand(), serial], [buildUsbFirmwareInspectionCommand(), serial]
    ])
    expect(dependencies.confirm).not.toHaveBeenCalled()
    expect(dependencies.notify).not.toHaveBeenCalled()
    await preparation.inspectAndOffer({ sendCommand }, serial)
    expect(sendCommand).toHaveBeenCalledTimes(2)
  })
  it('spaces three failed initial checks then imposes a five-minute cooldown without autonomous retries', async () => {
    vi.mocked(dependencies.verifyUsbDevice).mockRejectedValue(new Error('Windows lookup unavailable'))
    for (const [time, count] of [[0, 1], [9_999, 1], [10_000, 2], [39_999, 2], [40_000, 3], [339_999, 3], [340_000, 4]]) {
      now = time
      await preparation.inspectAndOffer({ sendCommand }, serial)
      expect(dependencies.verifyUsbDevice).toHaveBeenCalledTimes(count)
    }
    now = 1_000_000
    await Promise.resolve()
    expect(dependencies.verifyUsbDevice).toHaveBeenCalledTimes(4)
    expect(dependencies.log).toHaveBeenCalledTimes(4)
    expect(dependencies.notify).not.toHaveBeenCalled()
    expect(sendCommand).not.toHaveBeenCalled()
  })
  it('keeps an unavailable device cooldown independent from another DeskThing', async () => {
    installed = true
    vi.mocked(dependencies.verifyUsbDevice).mockImplementation(async (candidate) => {
      if (candidate === serial) throw new Error('Windows lookup unavailable')
      return true
    })
    await preparation.inspectAndOffer({ sendCommand }, serial)
    await preparation.inspectAndOffer({ sendCommand }, 'ANOTHERUNIT456')
    await preparation.inspectAndOffer({ sendCommand }, serial)
    expect(dependencies.verifyUsbDevice).toHaveBeenCalledTimes(2)
    expect(sendCommand).toHaveBeenCalledExactlyOnceWith(buildUsbFirmwareInspectionCommand(), 'ANOTHERUNIT456')
    expect(dependencies.notify).not.toHaveBeenCalled()
  })
  it('does not bypass a refused fresh identity after an initial inspection failure', async () => {
    sendCommand.mockRejectedValueOnce(new Error('The selected device is unavailable, unverified or blacklisted'))
    await preparation.inspectAndOffer({ sendCommand }, serial)
    vi.mocked(dependencies.verifyUsbDevice).mockResolvedValue(false)
    now = 10_000
    await preparation.inspectAndOffer({ sendCommand }, serial)
    expect(sendCommand).toHaveBeenCalledOnce()
    expect(dependencies.confirm).not.toHaveBeenCalled()
    expect(dependencies.notify).not.toHaveBeenCalled()
  })
  it.each(['discovery', 'bundle', 'inspection'])('stops the initial check when the platform stops during %s', async (phase) => {
    let active = true
    if (phase === 'discovery') vi.mocked(dependencies.verifyUsbDevice).mockImplementation(async () => { active = false; return true })
    if (phase === 'bundle') vi.mocked(dependencies.loadBundle).mockImplementation(async () => { active = false; return bundle })
    if (phase === 'inspection') sendCommand.mockImplementation(async () => { active = false; return inspection() })
    await preparation.inspectAndOffer({ sendCommand }, serial, () => active)
    now = 500_000
    await preparation.inspectAndOffer({ sendCommand }, serial, () => active)
    expect(dependencies.verifyUsbDevice).toHaveBeenCalledOnce()
    expect(sendCommand).toHaveBeenCalledTimes(phase === 'inspection' ? 1 : 0)
    expect(dependencies.confirm).not.toHaveBeenCalled()
    expect(dependencies.notify).not.toHaveBeenCalled()
  })
  it('does not run a due retry after shutdown', async () => {
    vi.mocked(dependencies.verifyUsbDevice).mockRejectedValue(new Error('Windows lookup unavailable'))
    await preparation.inspectAndOffer({ sendCommand }, serial)
    now = 500_000
    await preparation.inspectAndOffer({ sendCommand }, serial, () => false)
    expect(dependencies.verifyUsbDevice).toHaveBeenCalledOnce()
    expect(dependencies.notify).not.toHaveBeenCalled()
    expect(sendCommand).not.toHaveBeenCalled()
  })
  it.each(['discovery', 'inspection'])('does not defer or report an initial %s failure that arrives after shutdown', async (phase) => {
    let active = true
    const failAfterStop = async (): Promise<never> => { active = false; throw new Error('connection ended') }
    if (phase === 'discovery') vi.mocked(dependencies.verifyUsbDevice).mockImplementation(failAfterStop)
    else sendCommand.mockImplementation(failAfterStop)
    await preparation.inspectAndOffer({ sendCommand }, serial, () => active)
    expect(dependencies.log).not.toHaveBeenCalled()
    expect(dependencies.notify).not.toHaveBeenCalled()
    expect(dependencies.confirm).not.toHaveBeenCalled()
    // A future active refresh is not suppressed by a failed operation from a stopped platform.
    active = true
    installed = true
    vi.mocked(dependencies.verifyUsbDevice).mockResolvedValue(true)
    sendCommand.mockResolvedValue(inspection(true))
    await preparation.inspectAndOffer({ sendCommand }, serial, () => active)
    expect(dependencies.log).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('déjà vérifiée'))
  })
  it.each(['load-error', 'invalid-file-list'])('reports a genuine local bundle problem distinctly and fails closed: %s', async (failure) => {
    if (failure === 'load-error') vi.mocked(dependencies.loadBundle).mockRejectedValue(new Error('Le manifeste USB ne correspond pas au composant profile.'))
    else vi.mocked(dependencies.loadBundle).mockResolvedValue({ ...bundle, files: [] })
    await preparation.inspectAndOffer({ sendCommand }, serial)
    now = 500_000
    await preparation.inspectAndOffer({ sendCommand }, serial)
    expect(dependencies.loadBundle).toHaveBeenCalledOnce()
    expect(dependencies.confirm).not.toHaveBeenCalled()
    expect(sendCommand).not.toHaveBeenCalled()
    expect(dependencies.notify).toHaveBeenCalledExactlyOnceWith(
      'Les composants USB d’EVO n’ont pas pu être vérifiés.', expect.stringContaining('Aucune préparation'), true
    )
    expect(JSON.stringify(vi.mocked(dependencies.log).mock.calls)).not.toContain('déjà vérifiée')
  })
  it.each(['192.0.2.3:5555', 'SERIAL;reboot', 'SERIAL\nINJECT'])('rejects unsafe/network serial %s without any operation', async (candidate) => {
    await preparation.inspectAndOffer({ sendCommand }, candidate)
    expect(dependencies.verifyUsbDevice).not.toHaveBeenCalled()
    expect(sendCommand).not.toHaveBeenCalled()
  })
  it('does not reprovision already verified files after a reconnect or a new ADB server', async () => {
    installed = true
    await preparation.inspectAndOffer({ sendCommand }, serial)
    await preparation.inspectAndOffer({ sendCommand }, serial)
    expect(sendCommand).toHaveBeenCalledExactlyOnceWith(buildUsbFirmwareInspectionCommand(), serial)
    expect(dependencies.confirm).not.toHaveBeenCalled()
    expect(dependencies.notify).not.toHaveBeenCalled()
  })
  it('does not install or reboot an unsupported device firmware', async () => {
    sendCommand.mockResolvedValue(inspection().replace(SUPPORTED_DEVICE_ADBD_HASH, 'b'.repeat(64)))
    await preparation.inspectAndOffer({ sendCommand }, serial)
    await preparation.inspectAndOffer({ sendCommand }, serial)
    expect(sendCommand).toHaveBeenCalledExactlyOnceWith(buildUsbFirmwareInspectionCommand(), serial)
    expect(dependencies.confirm).not.toHaveBeenCalled()
    expect(dependencies.notify).toHaveBeenCalledExactlyOnceWith(
      'La préparation USB autonome est indisponible pour ce firmware.',
      expect.stringContaining('aucune modification'), true
    )
  })
  it('asks once per device/session and performs no writes when preparation is postponed', async () => {
    vi.mocked(dependencies.confirm).mockResolvedValue('later')
    await preparation.inspectAndOffer({ sendCommand }, serial)
    await preparation.inspectAndOffer({ sendCommand }, serial)
    expect(dependencies.confirm).toHaveBeenCalledExactlyOnceWith(serial)
    expect(sendCommand.mock.calls.every(([command]) => command === buildUsbFirmwareInspectionCommand())).toBe(true)
  })
  it('stages and installs through targeted ADB only without reboot when requested', async () => {
    await preparation.inspectAndOffer({ sendCommand }, serial)
    expect(dependencies.verifyUsbDevice).toHaveBeenCalledTimes(2)
    expect(sendCommand.mock.calls.every(([, target]) => target === serial)).toBe(true)
    const commands = sendCommand.mock.calls.map(([command]) => command as string)
    expect(commands.filter((command) => command.startsWith('push '))).toHaveLength(7)
    expect(commands).toContain("shell mkdir '/tmp/evo-usb-isolation-01234567-89ab-cdef-0123-456789abcdef'")
    // Only the copied files and their folder are removed, after the installation.
    const cleanup = commands.at(-1)!
    expect(cleanup).toMatch(/^shell rm -f '\/tmp\/evo-usb-isolation-01234567-89ab-cdef-0123-456789abcdef\/install\.sh' .*; rmdir '\/tmp\/evo-usb-isolation-01234567-89ab-cdef-0123-456789abcdef'$/)
    expect(cleanup).not.toMatch(/rm -r|\*/)
    expect(commands.indexOf(cleanup)).toBeGreaterThan(commands.findIndex((command) => command.includes("' install '")))
    expect(commands.some((command) => command.includes('kill-server') || command.includes('reboot'))).toBe(false)
    expect(dependencies.notify).toHaveBeenLastCalledWith('La préparation USB est installée, sans redémarrage.', expect.any(String))
  })
  it('reboots exactly the selected DeskThing only after explicit install-and-reboot consent and verified installation', async () => {
    vi.mocked(dependencies.confirm).mockResolvedValue('install-and-reboot')
    await preparation.inspectAndOffer({ sendCommand }, serial)
    expect(sendCommand.mock.calls.filter(([command]) => command === 'shell reboot')).toEqual([['shell reboot', serial]])
    const commands = sendCommand.mock.calls.map(([command]) => command as string)
    expect(commands.indexOf('shell reboot')).toBeGreaterThan(commands.findIndex((command) => command.includes("' install '")))
    expect(commands).not.toContain('kill-server')
    await preparation.inspectAndOffer({ sendCommand }, serial)
    expect(sendCommand.mock.calls.filter(([command]) => command === 'shell reboot')).toHaveLength(1)
  })
  it('does not write if USB identity changes while the consent dialog is open', async () => {
    vi.mocked(dependencies.verifyUsbDevice).mockResolvedValueOnce(true).mockResolvedValueOnce(false)
    await preparation.inspectAndOffer({ sendCommand }, serial)
    expect(sendCommand.mock.calls.every(([command]) => command === buildUsbFirmwareInspectionCommand())).toBe(true)
    expect(dependencies.notify).toHaveBeenCalledWith(expect.any(String), expect.stringContaining('ne redémarrera pas'), true)
  })
  it('does not write if firmware identity changes while the dialog is open', async () => {
    sendCommand.mockResolvedValueOnce(inspection()).mockResolvedValueOnce(inspection().replace(SUPPORTED_DEVICE_ADBD_HASH, 'b'.repeat(64)))
    await preparation.inspectAndOffer({ sendCommand }, serial)
    expect(sendCommand.mock.calls.every(([command]) => command === buildUsbFirmwareInspectionCommand())).toBe(true)
  })
  it('does not execute installation or reboot when device preflight refuses the staged bundle', async () => {
    vi.mocked(dependencies.confirm).mockResolvedValue('install-and-reboot')
    sendCommand.mockImplementation(async (command: string) => command === buildUsbFirmwareInspectionCommand() ? inspection() : 'EVO_USB_ISOLATION_UNSUPPORTED\n')
    await preparation.inspectAndOffer({ sendCommand }, serial)
    expect(sendCommand.mock.calls.some(([command]) => command.includes("' install '") || command === 'shell reboot')).toBe(false)
  })
  it('does not reboot after an unconfirmed install result', async () => {
    vi.mocked(dependencies.confirm).mockResolvedValue('install-and-reboot')
    sendCommand.mockImplementation(async (command: string) => {
      if (command === buildUsbFirmwareInspectionCommand()) return inspection()
      if (command.includes("' check '")) return 'EVO_USB_ISOLATION_SUPPORTED'
      return ''
    })
    await preparation.inspectAndOffer({ sendCommand }, serial)
    expect(sendCommand.mock.calls.some(([command]) => command === 'shell reboot')).toBe(false)
  })
  it.each(['copy', 'install'])('alerts once after an explicitly accepted %s failure and never retries preparation', async (phase) => {
    vi.mocked(dependencies.confirm).mockResolvedValue('install-and-reboot')
    sendCommand.mockImplementation(async (command: string) => {
      if (command === buildUsbFirmwareInspectionCommand()) return inspection()
      if (phase === 'copy' && command.startsWith('push ')) throw new Error('Command failed: secret staging command')
      if (command.includes("' check '")) return 'EVO_USB_ISOLATION_SUPPORTED'
      if (command.includes("' install '")) throw new Error('ADB Error: connection closed')
      return ''
    })
    await preparation.inspectAndOffer({ sendCommand }, serial)
    const commandCount = sendCommand.mock.calls.length
    now = 500_000
    await preparation.inspectAndOffer({ sendCommand }, serial)
    expect(sendCommand).toHaveBeenCalledTimes(commandCount)
    expect(dependencies.confirm).toHaveBeenCalledOnce()
    expect(sendCommand.mock.calls.some(([command]) => command === 'shell reboot' || command === 'kill-server')).toBe(false)
    expect(dependencies.notify).toHaveBeenCalledExactlyOnceWith(
      'La préparation USB demandée a été interrompue.',
      expect.stringContaining(phase === 'copy' ? 'copie des composants temporaires' : 'installation dans les deux systèmes internes'),
      true
    )
    const logged = JSON.stringify(vi.mocked(dependencies.log).mock.calls)
    expect(logged).not.toContain('secret staging command')
    expect(JSON.stringify(vi.mocked(dependencies.notify).mock.calls)).not.toContain('La préparation USB du DeskThing n’a pas été confirmée.')
  })
  it('accepts an installation that finished on the device after the client timed out, reading once', async () => {
    let installed = false
    sendCommand.mockImplementation(async (command: string) => {
      if (command === buildUsbFirmwareInspectionCommand()) return inspection(installed)
      if (command.includes("' check '")) return 'EVO_USB_ISOLATION_SUPPORTED'
      if (command.includes("' install '")) { installed = true; throw new Error('ADB command timed out') }
      return ''
    })
    await preparation.inspectAndOffer({ sendCommand }, serial)
    expect(dependencies.notify).toHaveBeenLastCalledWith('La préparation USB est installée, sans redémarrage.', expect.any(String))
    const commands = sendCommand.mock.calls.map(([command]) => command as string)
    const afterInstall = commands.slice(commands.findIndex((command) => command.includes("' install '")) + 1)
    expect(afterInstall.filter((command) => command === buildUsbFirmwareInspectionCommand())).toHaveLength(2)
  })
  it('still reports a timed-out installation the device did not finish', async () => {
    sendCommand.mockImplementation(async (command: string) => {
      if (command === buildUsbFirmwareInspectionCommand()) return inspection()
      if (command.includes("' check '")) return 'EVO_USB_ISOLATION_SUPPORTED'
      if (command.includes("' install '")) throw new Error('ADB command timed out')
      return ''
    })
    await preparation.inspectAndOffer({ sendCommand }, serial)
    expect(dependencies.notify).toHaveBeenLastCalledWith('La préparation USB demandée a été interrompue.', expect.stringContaining('installation dans les deux systèmes internes'), true)
  })
  it('does not reinstall or reboot if the read-only staged preflight finds a matching installation appeared meanwhile', async () => {
    vi.mocked(dependencies.confirm).mockResolvedValue('install-and-reboot')
    sendCommand.mockImplementation(async (command: string) => {
      if (command === buildUsbFirmwareInspectionCommand()) return inspection(installed)
      if (command.includes("' check '")) { installed = true; return 'EVO_USB_ISOLATION_ALREADY_INSTALLED' }
      return ''
    })
    await preparation.inspectAndOffer({ sendCommand }, serial)
    expect(sendCommand.mock.calls.some(([command]) => command.includes("' install '") || command === 'shell reboot')).toBe(false)
  })
  it('offers explicit completion when only the active system is prepared, without treating it as permanent', async () => {
    let completedBoth = false
    sendCommand.mockImplementation(async (command: string) => {
      if (command === buildUsbFirmwareInspectionCommand()) return inspection(true, false, completedBoth)
      if (command.includes("' check '")) return 'EVO_USB_ISOLATION_SUPPORTED'
      if (command.includes("' install '")) { completedBoth = true; return 'EVO_USB_ISOLATION_INSTALLED' }
      return ''
    })
    await preparation.inspectAndOffer({ sendCommand }, serial)
    expect(dependencies.confirm).toHaveBeenCalledExactlyOnceWith(serial)
    expect(sendCommand.mock.calls.filter(([command]) => command.includes("' install '"))).toHaveLength(1)
    await preparation.inspectAndOffer({ sendCommand }, serial)
    expect(sendCommand.mock.calls.filter(([command]) => command.includes("' install '"))).toHaveLength(1)
  })
  it('does not reboot if installation claims success without the two-slot attestation', async () => {
    vi.mocked(dependencies.confirm).mockResolvedValue('install-and-reboot')
    sendCommand.mockImplementation(async (command: string) => {
      if (command === buildUsbFirmwareInspectionCommand()) return inspection(installed, false, false)
      if (command.includes("' check '")) return 'EVO_USB_ISOLATION_SUPPORTED'
      if (command.includes("' install '")) { installed = true; return 'EVO_USB_ISOLATION_INSTALLED' }
      return ''
    })
    await preparation.inspectAndOffer({ sendCommand }, serial)
    expect(sendCommand.mock.calls.some(([command]) => command === 'shell reboot')).toBe(false)
    expect(dependencies.notify).toHaveBeenCalledWith(expect.any(String), expect.stringContaining('ne redémarrera pas'), true)
  })
  it('rejects conflicting staged preflight result lines', async () => {
    sendCommand.mockImplementation(async (command: string) => command === buildUsbFirmwareInspectionCommand() ? inspection() : 'EVO_USB_ISOLATION_SUPPORTED\nEVO_USB_ISOLATION_UNSUPPORTED')
    await preparation.inspectAndOffer({ sendCommand }, serial)
    expect(sendCommand.mock.calls.some(([command]) => command.includes("' install '") || command === 'shell reboot')).toBe(false)
  })
  it('does not accept a success token accompanied by a recovery-required result', async () => {
    vi.mocked(dependencies.confirm).mockResolvedValue('install-and-reboot')
    sendCommand.mockImplementation(async (command: string) => {
      if (command === buildUsbFirmwareInspectionCommand()) return inspection(installed)
      if (command.includes("' check '")) return 'EVO_USB_ISOLATION_SUPPORTED'
      if (command.includes("' install '")) {
        installed = true
        return 'EVO_USB_ISOLATION_INSTALLED\nEVO_USB_ISOLATION_RECOVERY_REQUIRED'
      }
      return ''
    })
    await preparation.inspectAndOffer({ sendCommand }, serial)
    expect(sendCommand.mock.calls.some(([command]) => command === 'shell reboot')).toBe(false)
    expect(dependencies.notify).toHaveBeenCalledWith(expect.any(String), expect.stringContaining('ne redémarrera pas'), true)
  })
  it('does not start a persistent installation after the platform stops during preflight', async () => {
    let active = true
    sendCommand.mockImplementation(async (command: string) => {
      if (command === buildUsbFirmwareInspectionCommand()) return inspection()
      if (command.includes("' check '")) { active = false; return 'EVO_USB_ISOLATION_SUPPORTED' }
      return ''
    })
    await preparation.inspectAndOffer({ sendCommand }, serial, () => active)
    expect(sendCommand.mock.calls.some(([command]) => command.includes("' install '") || command === 'shell reboot')).toBe(false)
  })
  it('does not write after the platform is stopped during its preparation dialog', async () => {
    let active = true
    vi.mocked(dependencies.confirm).mockImplementation(async () => { active = false; return 'install-and-reboot' })
    await preparation.inspectAndOffer({ sendCommand }, serial, () => active)
    expect(sendCommand.mock.calls.every(([command]) => command === buildUsbFirmwareInspectionCommand())).toBe(true)
  })
  it('keeps concurrent preparation single-flight', async () => {
    const first = preparation.inspectAndOffer({ sendCommand }, serial)
    expect(preparation.inspectAndOffer({ sendCommand }, serial)).toBe(first)
    await first
    expect(dependencies.confirm).toHaveBeenCalledOnce()
  })
  it('refuses unsafe temporary paths and never attempts automatic cleanup of unknown paths', async () => {
    dependencies.stageId = () => '../../other-device'
    await preparation.inspectAndOffer({ sendCommand }, serial)
    expect(sendCommand.mock.calls.every(([command]) => command === buildUsbFirmwareInspectionCommand())).toBe(true)
    expect(sendCommand.mock.calls.some(([command]) => command.includes('rm '))).toBe(false)
  })
})
