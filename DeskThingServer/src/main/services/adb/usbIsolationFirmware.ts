import { dialog } from 'electron'
import { createHash, randomUUID } from 'node:crypto'
import { lstat, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { getResourcesPath } from '@server/utils/resourcePath'
import logger from '@server/utils/logger'
import { discoverDeskThingUsb } from '@server/services/usbEnrollment'

export const USB_FIRMWARE_PROFILE = 'deskthing-evo-ffs-msos-v1'
export const SUPPORTED_DEVICE_ADBD_HASH = 'e27bebab84cb387ff4ba9ae26f9d56bc6bc86e81907f6f79c648a308d9c266f1'
export const USB_DESCRIPTOR_LIBRARY_HASH = 'a9bf2f1370daf8a28299bbef359ba6e074e6a424bc1d74f1f1033da9faae4421'
const INSTALL_DIRECTORY = '/usr/lib/deskthing-evo/usb-isolation'
const INIT_PATH = '/etc/init.d/S49usbgadget'
const LIBRARY_NAME = 'libevo_ffs_descriptor.so'
const STAGE_PREFIX = '/tmp/evo-usb-isolation-'
const BOTH_SLOTS_ATTESTATION = '/var/lib/deskthing-evo/usb-isolation-state/both-slots'
const BUNDLE_FILENAMES = ['install.sh', 'install-slot.sh', 'launch-adbd.sh', LIBRARY_NAME, 'profile', 'manifest.sha256', 'S49usbgadget']
const MANIFEST_FILENAMES = ['launch-adbd.sh', LIBRARY_NAME, 'profile', 'S49usbgadget']

export interface UsbFirmwareAdbService {
  sendCommand(command: string, deviceId?: string): Promise<string>
}

export interface UsbFirmwareBundle {
  files: { name: string; localPath: string; sha256: string }[]
  installedHashes: Record<string, string>
  attestationHashes: { manifest: string; engine: string; installer: string }
}

export type UsbFirmwareChoice = 'install-and-reboot' | 'install-only' | 'later'
export type UsbFirmwareState = 'installed-active' | 'installed-pending-reboot' | 'supported-unprepared' | 'supported-partial-preparation' | 'unsupported'

const sha256 = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex')
const remoteShell = (script: string): string => `shell "${script.replace(/"/g, '\\"')}"`

export function assertFirmwareBundleManifest(manifest: string, files: UsbFirmwareBundle['files']): void {
  const entries = manifest.split(/\r?\n/).filter(Boolean).map((line) => /^([a-f0-9]{64})  ([A-Za-z0-9_.-]+)$/.exec(line))
  if (entries.length !== MANIFEST_FILENAMES.length || entries.some((entry) => !entry)) throw new Error('Le manifeste USB ne contient pas les quatre fichiers attendus.')
  for (const name of MANIFEST_FILENAMES) {
    const matches = entries.filter((entry) => entry?.[2] === name)
    if (matches.length !== 1 || matches[0]?.[1] !== files.find((file) => file.name === name)?.sha256) {
      throw new Error(`Le manifeste USB ne correspond pas au composant ${name}.`)
    }
  }
}

/** Engine and installer of earlier releases that installed these same files. */
const PREVIOUS_ENGINE_ATTESTATIONS: ReadonlyArray<readonly [engine: string, installer: string]> = [
  ['827f986addd43c025ba12f52d376c53c56bab5a6e0002d4723b1e140b8d6540b', '2ec1cef25dde373291d287b25b3927ba85e2b02e0f59ab2cbc01fcaf4cb8cb68']
]

const hasExactResult = (response: string, result: string): boolean => {
  const statuses = response.split(/\r?\n/).map((line) => line.trim()).filter((line) => line.startsWith('EVO_USB_ISOLATION_'))
  return statuses.length === 1 && statuses[0] === result
}

export async function loadUsbFirmwareBundle(): Promise<UsbFirmwareBundle> {
  const directory = getResourcesPath('scripts', 'usb_isolation')
  const sources = [
    ...['install.sh', 'install-slot.sh', 'launch-adbd.sh', LIBRARY_NAME, 'profile', 'manifest.sha256'].map((name) => ({ name, localPath: join(directory, name) })),
    { name: 'S49usbgadget', localPath: getResourcesPath('scripts', 'restart_script', 'rootfs', 'etc', 'init.d', 'S49usbgadget') }
  ]
  const contents = new Map<string, Buffer>()
  const files: UsbFirmwareBundle['files'] = []
  for (const source of sources) {
    const info = await lstat(source.localPath)
    if (!info.isFile() || info.isSymbolicLink() || /["\r\n\0]/.test(source.localPath)) {
      throw new Error('Le composant de préparation USB n’est pas un fichier local sûr.')
    }
    const bytes = await readFile(source.localPath)
    contents.set(source.name, bytes)
    files.push({ ...source, sha256: sha256(bytes) })
  }
  if (contents.get('profile')?.toString('utf8') !== `${USB_FIRMWARE_PROFILE}\n` ||
    files.find((file) => file.name === LIBRARY_NAME)?.sha256 !== USB_DESCRIPTOR_LIBRARY_HASH) {
    throw new Error('Le profil USB ou sa bibliothèque ne correspond pas au composant vérifié.')
  }
  assertFirmwareBundleManifest(contents.get('manifest.sha256')!.toString('utf8'), files)
  const enginePins = [...contents.get('install.sh')!.toString('utf8').matchAll(/^ENGINE_HASH=([a-f0-9]{64})\r?$/gm)]
  const engineHash = files.find((file) => file.name === 'install-slot.sh')!.sha256
  if (enginePins.length !== 1 || enginePins[0][1] !== engineHash) {
    throw new Error('Le moteur de préparation USB ne correspond pas à l’orchestrateur vérifié.')
  }
  const installedHashes: Record<string, string> = { '/usr/bin/adbd': SUPPORTED_DEVICE_ADBD_HASH }
  for (const name of ['launch-adbd.sh', LIBRARY_NAME]) {
    installedHashes[`${INSTALL_DIRECTORY}/${name}`] = files.find((file) => file.name === name)!.sha256
  }
  installedHashes[INIT_PATH] = files.find((file) => file.name === 'S49usbgadget')!.sha256
  return {
    files,
    installedHashes,
    attestationHashes: {
      manifest: files.find((file) => file.name === 'manifest.sha256')!.sha256,
      engine: engineHash,
      installer: files.find((file) => file.name === 'install.sh')!.sha256
    }
  }
}

/** Only fixed-path reads. In particular, this never executes a device script. */
export function buildUsbFirmwareInspectionCommand(): string {
  const gadget = '/sys/kernel/config/usb_gadget/g1'
  const commands = [
    "printf 'EVO_USB_FIRMWARE_V1\\n'",
    `sha256sum '/usr/bin/adbd' '${INIT_PATH}' '${INSTALL_DIRECTORY}/launch-adbd.sh' '${INSTALL_DIRECTORY}/${LIBRARY_NAME}' 2>/dev/null || true`,
    `if [ -e '${INSTALL_DIRECTORY}/profile' ]; then printf 'EVO_PROFILE_EXISTS=1\\n'; else printf 'EVO_PROFILE_EXISTS=0\\n'; fi`,
    "printf 'EVO_PROFILE='",
    `cat '${INSTALL_DIRECTORY}/profile' 2>/dev/null || true`,
    "printf '\\nEVO_BOTH_SLOTS_BEGIN\\n'",
    `cat '${BOTH_SLOTS_ATTESTATION}' 2>/dev/null || true`,
    "printf '\\nEVO_BOTH_SLOTS_END\\n'"
  ]
  for (const [label, file] of [
    ['VENDOR', 'idVendor'], ['PRODUCT', 'idProduct'], ['REVISION', 'bcdDevice'],
    ['DEVICE_CLASS', 'bDeviceClass'], ['OS_DESCRIPTORS', 'os_desc/use']
  ]) {
    commands.push(`printf 'EVO_${label}='`, `cat '${gadget}/${file}' 2>/dev/null || true`, "printf '\\n'")
  }
  return remoteShell(commands.join('; '))
}

export function classifyUsbFirmware(response: string, bundle: UsbFirmwareBundle): UsbFirmwareState {
  const lines = response.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
  if (lines.filter((line) => line === 'EVO_USB_FIRMWARE_V1').length !== 1) return 'unsupported'
  const value = (name: string): string | undefined => {
    const values = lines.filter((line) => line.startsWith(`EVO_${name}=`))
    return values.length === 1 ? values[0].slice(`EVO_${name}=`.length) : undefined
  }
  const hashes = new Map<string, string>()
  for (const line of lines) {
    const match = /^([a-f0-9]{64})\s+(\/\S+)$/.exec(line)
    if (!match) continue
    if (hashes.has(match[2])) return 'unsupported'
    hashes.set(match[2], match[1])
  }
  if (value('VENDOR') !== '0x1d6b' || value('PRODUCT') !== '0x1014' ||
    hashes.get('/usr/bin/adbd') !== SUPPORTED_DEVICE_ADBD_HASH) return 'unsupported'
  if (value('PROFILE_EXISTS') === '0' && value('PROFILE') === '') return 'supported-unprepared'
  if (value('PROFILE_EXISTS') !== '1' || value('PROFILE') !== USB_FIRMWARE_PROFILE ||
    Object.entries(bundle.installedHashes).some(([file, expected]) => hashes.get(file) !== expected)) return 'unsupported'
  // Active-system files alone do not prove a durable installation: this device
  // can boot either system partition. Only the coordinator's verified two-slot
  // attestation for the same startup version satisfies first-time preparation.
  const begins = lines.flatMap((line, index) => line === 'EVO_BOTH_SLOTS_BEGIN' ? [index] : [])
  const ends = lines.flatMap((line, index) => line === 'EVO_BOTH_SLOTS_END' ? [index] : [])
  const startupHash = bundle.installedHashes[INIT_PATH]
  const bothSlotsFor = (engine: string, installer: string): string[] => [
    USB_FIRMWARE_PROFILE, `system_a=${startupHash}`, `system_b=${startupHash}`,
    `manifest=${bundle.attestationHashes.manifest}`, `engine=${engine}`, `installer=${installer}`
  ]
  const bothSlotsActual = begins.length === 1 && ends.length === 1 && ends[0] > begins[0]
    ? lines.slice(begins[0] + 1, ends[0]) : []
  // The installed files are checked above. An attestation written by an
  // earlier engine for these same files stays valid, so a fix to the engine
  // alone does not ask the user to prepare an already prepared DeskThing again.
  const accepted = [[bundle.attestationHashes.engine, bundle.attestationHashes.installer], ...PREVIOUS_ENGINE_ATTESTATIONS]
  if (!accepted.some(([engine, installer]) => {
    const expected = bothSlotsFor(engine, installer)
    return bothSlotsActual.length === expected.length && bothSlotsActual.every((line, index) => line === expected[index])
  })) {
    return 'supported-partial-preparation'
  }
  return value('REVISION') === '0x0101' && value('DEVICE_CLASS') === '0xff' && value('OS_DESCRIPTORS') === '1'
    ? 'installed-active' : 'installed-pending-reboot'
}

export interface UsbFirmwarePreparationDependencies {
  loadBundle: () => Promise<UsbFirmwareBundle>
  verifyUsbDevice: (serial: string) => Promise<boolean>
  confirm: (serial: string) => Promise<UsbFirmwareChoice>
  notify: (message: string, detail: string, error?: boolean) => Promise<void>
  log: (message: string, error?: unknown) => void
  stageId: () => string
  now?: () => number
}

const INITIAL_INSPECTION_DELAYS_MS = [10_000, 30_000, 300_000]

/** Child-process errors may contain an entire command or output; never log them verbatim. */
function describeFirmwareFailure(error: unknown): string {
  const details = error && typeof error === 'object' ? error as Record<string, unknown> : {}
  const message = error instanceof Error ? error.message : ''
  const safeValue = (value: unknown): string =>
    typeof value === 'number' && Number.isFinite(value) ? String(value) :
      typeof value === 'string' && /^[A-Za-z0-9_-]{1,48}$/.test(value) ? value : 'unknown'
  const duration = (value: unknown): string => Number.isSafeInteger(value) && Number(value) >= 0 ? String(value) : 'unknown'
  const reason = message === 'The selected device is unavailable, unverified or blacklisted'
    ? 'device-unavailable-or-refused'
    : /timed out|délai dépassé/i.test(message) ? 'timeout'
      : /manifeste|profil USB|bibliothèque|lot de préparation|moteur de préparation|composant de préparation/i.test(message)
        ? 'local-components-invalid' : 'verification-unavailable-or-refused'
  return `reason=${reason}, name=${safeValue(details.name)}, code=${safeValue(details.code)}, killed=${typeof details.killed === 'boolean' ? details.killed : 'unknown'}, signal=${safeValue(details.signal)}, elapsedMs=${duration(details.elapsedMs)}, timeoutMs=${duration(details.timeoutMs)}`
}

/** An opt-in device preparation, never an ADB-recovery action. */
export class UsbIsolationFirmwarePreparation {
  private readonly completed = new Set<string>()
  private readonly offered = new Set<string>()
  private readonly reportedFailures = new Set<string>()
  private readonly initialInspectionRetries = new Map<string, { failures: number; retryAt: number }>()
  private readonly inFlight = new Map<string, Promise<void>>()

  constructor(private readonly dependencies: UsbFirmwarePreparationDependencies) {}

  inspectAndOffer(adb: UsbFirmwareAdbService, serial: string, isActive: () => boolean = () => true): Promise<void> {
    if (!/^[A-Za-z0-9._-]+$/.test(serial) || !isActive() || this.completed.has(serial) || this.reportedFailures.has(serial)) return Promise.resolve()
    const existing = this.inFlight.get(serial)
    if (existing) return existing
    const retry = this.initialInspectionRetries.get(serial)
    if (retry && (this.dependencies.now?.() ?? Date.now()) < retry.retryAt) return Promise.resolve()
    const progress = { phase: 'demande de confirmation' }
    const operation = this.prepare(adb, serial, isActive, progress).catch((error) => {
      if (this.reportedFailures.has(serial)) return
      this.reportedFailures.add(serial)
      this.dependencies.log(`Préparation USB interrompue pour ${serial} (${progress.phase} ; ${describeFirmwareFailure(error)}).`)
      if (!isActive()) return
      return this.dependencies.notify(
        'La préparation USB demandée a été interrompue.',
        `Étape concernée : ${progress.phase}. EVO ne redémarrera pas cet appareil automatiquement et ne relancera pas son installation pendant cette session. Les autres appareils ne sont pas concernés. Consulte les journaux avant un nouvel essai.`,
        true
      ).catch((notificationError) => this.dependencies.log(`Le message USB n’a pas pu être affiché (${describeFirmwareFailure(notificationError)}).`))
    }).finally(() => this.inFlight.delete(serial))
    this.inFlight.set(serial, operation)
    return operation
  }

  private deferInitialInspection(serial: string, phase: string, error: unknown): void {
    const previous = this.initialInspectionRetries.get(serial)
    const failures = previous && previous.failures < INITIAL_INSPECTION_DELAYS_MS.length ? previous.failures + 1 : 1
    const delay = INITIAL_INSPECTION_DELAYS_MS[failures - 1]
    this.initialInspectionRetries.set(serial, { failures, retryAt: (this.dependencies.now?.() ?? Date.now()) + delay })
    this.dependencies.log(`Vérification USB initiale différée pour ${serial} (${phase} ; tentative=${failures}, repriseAprèsMs=${delay}, ${describeFirmwareFailure(error)}). Aucune préparation ni aucun redémarrage demandé.`)
  }

  private async prepare(adb: UsbFirmwareAdbService, serial: string, isActive: () => boolean, progress: { phase: string }): Promise<void> {
    // Ordinary refresh calls drive these retries. No timer may reopen a dialog
    // or start preparation after a disconnect/shutdown.
    try {
      if (!isActive() || !(await this.dependencies.verifyUsbDevice(serial))) return
    } catch (error) {
      if (isActive()) this.deferInitialInspection(serial, 'identification Windows', error)
      return
    }
    if (!isActive()) return
    let bundle: UsbFirmwareBundle
    try {
      bundle = await this.dependencies.loadBundle()
      if (bundle.files.length !== BUNDLE_FILENAMES.length || BUNDLE_FILENAMES.some((name) => bundle.files.filter((file) => file.name === name).length !== 1)) {
        throw new Error('Le lot de préparation USB contient des fichiers inattendus.')
      }
    } catch (error) {
      this.reportedFailures.add(serial)
      this.dependencies.log(`Composants locaux de préparation USB invalides ou indisponibles pour ${serial} (${describeFirmwareFailure(error)}). Aucune modification appliquée.`)
      if (isActive()) await this.dependencies.notify(
        'Les composants USB d’EVO n’ont pas pu être vérifiés.',
        'Aucune préparation ni aucun redémarrage du DeskThing n’a été demandé. Vérifie ou réinstalle le logiciel EVO avant de demander une préparation USB. Les autres appareils ne sont pas concernés.',
        true
      ).catch((notificationError) => this.dependencies.log(`Le message sur les composants USB n’a pas pu être affiché (${describeFirmwareFailure(notificationError)}).`))
      return
    }
    if (!isActive()) return
    const inspectionCommand = buildUsbFirmwareInspectionCommand()
    let state: UsbFirmwareState
    try {
      state = classifyUsbFirmware(await adb.sendCommand(inspectionCommand, serial), bundle)
    } catch (error) {
      if (isActive()) this.deferInitialInspection(serial, 'lecture du firmware', error)
      return
    }
    if (!isActive()) return
    this.initialInspectionRetries.delete(serial)
    if (state.startsWith('installed-')) {
      this.completed.add(serial)
      this.dependencies.log(`Préparation USB persistante déjà vérifiée pour ${serial} (${state}).`)
      return
    }
    if (state === 'unsupported') {
      this.completed.add(serial)
      this.dependencies.log(`Firmware USB non reconnu pour ${serial} ; aucune préparation appliquée.`)
      if (isActive()) {
        await this.dependencies.notify(
          'La préparation USB autonome est indisponible pour ce firmware.',
          `EVO n’a appliqué aucune modification au DeskThing ${serial} et ne le redémarrera pas. L’isolation actuelle ne suffit pas à garantir sa reconnaissance après une réinstallation de Windows. Consulte les journaux pour identifier le firmware pris en charge.`,
          true
        ).catch((error) => this.dependencies.log(`Le message sur le firmware USB non reconnu n’a pas pu être affiché (${describeFirmwareFailure(error)}).`))
      }
      return
    }
    if (this.offered.has(serial) || !isActive()) return
    this.offered.add(serial)
    const choice = await this.dependencies.confirm(serial)
    if (choice === 'later' || !isActive()) return
    progress.phase = 'nouvelle vérification de l’appareil'
    // Confirm the same physical USB unit and current firmware again after the
    // user dialog. A phone, changed firmware or newly ambiguous serial is refused.
    if (!(await this.dependencies.verifyUsbDevice(serial))) throw new Error('L’identité USB du DeskThing a changé.')
    state = classifyUsbFirmware(await adb.sendCommand(inspectionCommand, serial), bundle)
    if (state.startsWith('installed-')) { this.completed.add(serial); return }
    if (!['supported-unprepared', 'supported-partial-preparation'].includes(state)) throw new Error('Le firmware a changé avant sa préparation.')
    if (!isActive()) return
    const token = this.dependencies.stageId()
    if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(token)) {
      throw new Error('Identifiant de préparation USB invalide.')
    }
    const stage = `${STAGE_PREFIX}${token}`
    progress.phase = 'copie des composants temporaires'
    await adb.sendCommand(`shell mkdir '${stage}'`, serial)
    try {
      await this.installFromStage(adb, serial, stage, bundle, choice, inspectionCommand, isActive, progress)
    } finally {
      // Remove only the files this run copied, then the now empty folder.
      const names = bundle.files.map((file) => file.name).filter((name) => /^[A-Za-z0-9_.-]+$/.test(name))
      await adb.sendCommand(`shell rm -f ${names.map((name) => `'${stage}/${name}'`).join(' ')}; rmdir '${stage}'`, serial)
        .catch(() => undefined)
    }
  }

  private async installFromStage(
    adb: UsbFirmwareAdbService, serial: string, stage: string, bundle: UsbFirmwareBundle, choice: UsbFirmwareChoice,
    inspectionCommand: string, isActive: () => boolean, progress: { phase: string }
  ): Promise<void> {
    for (const file of bundle.files) {
      if (!/^[A-Za-z0-9_.-]+$/.test(file.name) || /["\r\n\0]/.test(file.localPath)) throw new Error('Chemin de composant USB invalide.')
      await adb.sendCommand(`push "${file.localPath}" ${stage}/${file.name}`, serial)
    }
    // Staging is temporary; do not begin a persistent device change after the
    // platform stopped while those files were being copied.
    if (!isActive()) return
    progress.phase = 'contrôle préalable à l’installation'
    const preflight = await adb.sendCommand(`shell sh '${stage}/install.sh' check '${stage}'`, serial)
    if (hasExactResult(preflight, 'EVO_USB_ISOLATION_ALREADY_INSTALLED')) {
      const currentState = classifyUsbFirmware(await adb.sendCommand(inspectionCommand, serial), bundle)
      if (!currentState.startsWith('installed-')) throw new Error('La préparation USB annoncée ne correspond pas aux fichiers vérifiés.')
      this.completed.add(serial)
      return
    }
    if (!hasExactResult(preflight, 'EVO_USB_ISOLATION_SUPPORTED')) throw new Error('Le contrôle préalable de la préparation USB a été refusé.')
    if (!isActive()) return
    progress.phase = 'installation dans les deux systèmes internes'
    let installation: string
    try {
      installation = await adb.sendCommand(`shell sh '${stage}/install.sh' install '${stage}'`, serial)
    } catch (error) {
      // A client time-out does not stop the script on the device, which may
      // still finish. Read the files once before reporting a failure.
      const afterError = classifyUsbFirmware(await adb.sendCommand(inspectionCommand, serial), bundle)
      if (!afterError.startsWith('installed-')) throw error
      installation = 'EVO_USB_ISOLATION_INSTALLED'
    }
    if (!hasExactResult(installation, 'EVO_USB_ISOLATION_INSTALLED') && !hasExactResult(installation, 'EVO_USB_ISOLATION_ALREADY_INSTALLED')) {
      throw new Error('La préparation USB ne fournit pas de résultat final confirmé.')
    }
    progress.phase = 'vérification des fichiers installés'
    const installedState = classifyUsbFirmware(await adb.sendCommand(inspectionCommand, serial), bundle)
    if (!installedState.startsWith('installed-')) throw new Error('Les fichiers USB installés ne correspondent pas au profil vérifié.')
    this.completed.add(serial)
    if (choice === 'install-and-reboot' && isActive()) {
      // This single reboot was explicitly selected in the first preparation
      // dialog. Never stop an ADB server, a hub or another device here.
      progress.phase = 'redémarrage demandé du seul DeskThing'
      await adb.sendCommand('shell reboot', serial)
      await this.dependencies.notify('La préparation USB est installée.', `Le redémarrage du seul DeskThing ${serial} a été demandé pour l’activer. Les prochaines reconnexions ADB ne relanceront pas cette préparation.`)
    } else if (isActive()) {
      await this.dependencies.notify('La préparation USB est installée, sans redémarrage.', `Elle sera activée au prochain redémarrage du DeskThing ${serial}. EVO ne l’a pas redémarré. Les prochaines reconnexions ADB ne relanceront pas cette préparation.`)
    }
  }
}

const firmwarePreparation = new UsbIsolationFirmwarePreparation({
  loadBundle: loadUsbFirmwareBundle,
  verifyUsbDevice: async (serial) => {
    const evidence = await discoverDeskThingUsb()
    if (!evidence.success) return false
    const candidates = evidence.devices?.filter((device) => device.serial === serial) || []
    return candidates.length === 1 && candidates[0].activeIsolationVerified &&
      candidates[0].usbIdentity === 'VID_1D6B&PID_1014' &&
      candidates[0].busReportedDeviceDescription === 'Superbird' && !candidates[0].rejectionReason
  },
  confirm: async (serial) => {
    const answer = await dialog.showMessageBox({
      type: 'question', title: 'DeskThing Evo — préparation USB autonome',
      message: `Préparer durablement la connexion USB du DeskThing ${serial} ?`,
      detail: 'Cette préparation ajoute ou complète le composant USB dans les deux systèmes internes du seul DeskThing, avec sauvegarde de leurs réglages précédents. Elle ne change pas le choix du système de démarrage. ADB, les applications et le client restent utilisés normalement. Le nouveau profil est conçu pour permettre à Windows de reconnaître son interface dédiée après une réinstallation. Son activation nécessite un redémarrage du DeskThing ; aucun téléphone, dock ou serveur ADB partagé ne sera redémarré. Tu peux préparer maintenant et reporter ce redémarrage.',
      buttons: ['Préparer et redémarrer ce DeskThing', 'Préparer sans redémarrer', 'Plus tard'],
      defaultId: 2, cancelId: 2, noLink: true
    })
    return answer.response === 0 ? 'install-and-reboot' : answer.response === 1 ? 'install-only' : 'later'
  },
  notify: async (message, detail, error) => {
    await dialog.showMessageBox({ type: error ? 'warning' : 'info', title: 'DeskThing Evo — préparation USB', message, detail, buttons: ['Compris'], noLink: true })
  },
  log: (message, error) => {
    if (error) logger.warn(message, { source: 'usbIsolationFirmware', error: error as Error })
    else logger.info(message, { source: 'usbIsolationFirmware' })
  },
  stageId: randomUUID
})

export function offerUsbIsolationFirmware(
  adb: UsbFirmwareAdbService,
  serial: string,
  isActive: () => boolean = () => true
): Promise<void> {
  if (process.platform !== 'win32') return Promise.resolve()
  return firmwarePreparation.inspectAndOffer(adb, serial, isActive)
}
