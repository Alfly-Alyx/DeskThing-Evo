import { app, dialog, Notification } from 'electron'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { lstat, mkdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import logger from '@server/utils/logger'

const execFileAsync = promisify(execFile)
const HELPER_NAME = 'Enroll-DeskThingUsb.ps1'
const HELPER_TIMEOUT_MS = 60_000
const ENROLLMENT_TIMEOUT_MS = 180_000
const DIAGNOSTIC_RETRY_LIMIT = 3
const DIAGNOSTIC_COOLDOWN_MS = 5 * 60_000

interface PendingUsbEnrollment {
  device: UsbEnrollmentDevice
  backupPath: string
  reportPath: string
}

// A timed-out wrapper may leave its elevated child running. Keep the selected
// unit pending for this app session until a correlated final report appears.
const pendingEnrollments = new Map<string, PendingUsbEnrollment>()
const enrollmentKey = (device: UsbEnrollmentDevice): string => device.instanceId.toUpperCase()

export interface UsbEnrollmentDevice {
  serial: string
  instanceId: string
  physicalInstanceId: string
  usbIdentity: string
  status: string
  busReportedDeviceDescription: string | null
  registryGuids: string[]
  androidInterfaceActive: boolean
  evoInterfaceActive: boolean
  activeIsolationVerified: boolean
  physicalReconnectRequired: boolean
  identification:
    'shared-adb-exact' | 'usb-superbird-exact' | 'existing-evo-interface' | 'unverified'
  canEnroll: boolean
  rejectionReason: string | null
}

export interface UsbEnrollmentReport {
  schemaVersion: 1
  mode: 'Discover' | 'Status' | 'Enroll' | 'Restore'
  success: boolean
  nativeBackendOnly: true
  changed?: boolean
  configurationChangeAttempted?: boolean
  physicalReconnectRequired?: boolean
  sharedServer?: { available: boolean; error: string | null }
  devices?: UsbEnrollmentDevice[]
  rejectedCandidates?: { instanceId: string; reason: string }[]
  backupPath?: string
  error?: string
  reportError?: string
  rollbackSucceeded?: boolean
  manualRecoveryRequired?: boolean
}

export function canPrepareUsbDevice(device: UsbEnrollmentDevice): boolean {
  if (!device.canEnroll || device.rejectionReason) return false
  if (device.identification === 'shared-adb-exact') return true
  return (
    device.identification === 'usb-superbird-exact' &&
    device.usbIdentity === 'VID_1D6B&PID_1014' &&
    device.busReportedDeviceDescription === 'Superbird'
  )
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** Treat the elevated helper's output as data, not as instructions or shell input. */
export function parseUsbEnrollmentReport(text: string): UsbEnrollmentReport {
  const report: unknown = JSON.parse(text.trim().replace(/^\uFEFF/, ''))
  if (
    !isRecord(report) ||
    report.schemaVersion !== 1 ||
    report.nativeBackendOnly !== true ||
    typeof report.success !== 'boolean' ||
    !['Discover', 'Status', 'Enroll', 'Restore'].includes(String(report.mode))
  ) {
    throw new Error('Le diagnostic USB a renvoyé un format incompatible.')
  }
  if (report.success && !Array.isArray(report.devices)) {
    throw new Error('Le diagnostic USB ne contient pas de liste de périphériques valide.')
  }
  if (report.devices !== undefined) {
    if (!Array.isArray(report.devices)) throw new Error('Liste USB invalide.')
    for (const device of report.devices) {
      if (
        !isRecord(device) ||
        typeof device.serial !== 'string' ||
        !/^[A-Za-z0-9._-]+$/.test(device.serial) ||
        typeof device.instanceId !== 'string' ||
        !/^USB\\(?:VID_1D6B&PID_1014|VID_18D1&PID_4E40)(?:&MI_[0-9A-F]{2})?\\[^\\\r\n\0]+$/i.test(
          device.instanceId
        ) ||
        typeof device.physicalInstanceId !== 'string' ||
        !/^USB\\(?:VID_1D6B&PID_1014|VID_18D1&PID_4E40)\\[A-Za-z0-9._-]+$/i.test(
          device.physicalInstanceId
        ) ||
        device.physicalInstanceId.split('\\').at(-1) !== device.serial ||
        typeof device.usbIdentity !== 'string' ||
        !['VID_1D6B&PID_1014', 'VID_18D1&PID_4E40'].includes(device.usbIdentity) ||
        typeof device.status !== 'string' ||
        (device.busReportedDeviceDescription !== null &&
          typeof device.busReportedDeviceDescription !== 'string') ||
        (device.rejectionReason !== null && typeof device.rejectionReason !== 'string') ||
        !Array.isArray(device.registryGuids) ||
        !device.registryGuids.every((guid) => typeof guid === 'string') ||
        ![
          'shared-adb-exact',
          'usb-superbird-exact',
          'existing-evo-interface',
          'unverified'
        ].includes(String(device.identification)) ||
        [
          'canEnroll',
          'activeIsolationVerified',
          'physicalReconnectRequired',
          'androidInterfaceActive',
          'evoInterfaceActive'
        ].some((key) => typeof device[key] !== 'boolean')
      ) {
        throw new Error('Le diagnostic USB contient une identité de périphérique invalide.')
      }
    }
  }
  if (
    report.sharedServer !== undefined &&
    (!isRecord(report.sharedServer) || typeof report.sharedServer.available !== 'boolean')
  ) {
    throw new Error('Le diagnostic du serveur partagé est invalide.')
  }
  return report as unknown as UsbEnrollmentReport
}

export function quotePowerShellLiteral(value: string): string {
  if (/[\0\r\n]/.test(value)) throw new Error('Argument Windows invalide.')
  return `'${value.replace(/'/g, "''")}'`
}

export function assertEnrollmentReportCorrelation(
  report: UsbEnrollmentReport,
  device: UsbEnrollmentDevice,
  backupPath: string
): void {
  if (
    report.mode !== 'Enroll' ||
    typeof report.backupPath !== 'string' ||
    path.resolve(report.backupPath).toLowerCase() !== path.resolve(backupPath).toLowerCase() ||
    report.devices?.length !== 1 ||
    report.devices[0].serial !== device.serial ||
    report.devices[0].instanceId.toUpperCase() !== device.instanceId.toUpperCase() ||
    report.devices[0].physicalInstanceId.toUpperCase() !== device.physicalInstanceId.toUpperCase()
  ) {
    throw new Error('Le rapport USB ne correspond pas à cette opération et à ce DeskThing.')
  }
}

export function isEnrollmentTimeout(error: unknown): boolean {
  if (!isRecord(error)) return false
  return error.killed === true || error.code === 'ETIMEDOUT'
}

function getPowerShellPath(): string {
  return path.join(
    process.env.SystemRoot || 'C:\\Windows',
    'System32',
    'WindowsPowerShell',
    'v1.0',
    'powershell.exe'
  )
}

export function resolveUsbEnrollmentHelper(): string {
  const candidates = app.isPackaged
    ? [
        path.join(process.resourcesPath, 'usb-isolation', HELPER_NAME),
        path.join(
          process.resourcesPath,
          'app.asar.unpacked',
          'resources',
          'usb-isolation',
          HELPER_NAME
        )
      ]
    : [
        path.join(app.getAppPath(), 'resources', 'usb-isolation', HELPER_NAME),
        path.join(process.cwd(), 'resources', 'usb-isolation', HELPER_NAME)
      ]
  const helper = candidates.find((candidate) => existsSync(candidate))
  if (!helper)
    throw new Error('Le composant de configuration USB manque dans cette installation EVO.')
  return helper
}

function encodedPowerShell(script: string): string[] {
  return [
    '-NoProfile',
    '-NonInteractive',
    '-ExecutionPolicy',
    'Bypass',
    '-EncodedCommand',
    Buffer.from(script, 'utf16le').toString('base64')
  ]
}

class UsbDiagnosticError extends Error {}

/** Preserve useful process evidence without exposing commands, paths or CLIXML. */
function diagnosticError(
  mode: 'Discover' | 'Status',
  error: unknown,
  elapsedMs?: number
): UsbDiagnosticError {
  if (error instanceof UsbDiagnosticError) return error
  const details = isRecord(error) ? error : {}
  const code =
    typeof details.code === 'number' ||
    (typeof details.code === 'string' && /^[A-Z0-9_]{1,40}$/i.test(details.code))
      ? String(details.code)
      : 'unknown'
  const signal =
    typeof details.signal === 'string' && /^SIG[A-Z0-9]{1,20}$/.test(details.signal)
      ? details.signal
      : 'unknown'
  const killed = typeof details.killed === 'boolean' ? String(details.killed) : 'unknown'
  const stderrFormat =
    typeof details.stderr === 'string' && details.stderr.includes('#< CLIXML')
      ? 'CLIXML'
      : 'unknown'
  const reason = isEnrollmentTimeout(error)
    ? 'délai dépassé ou processus arrêté'
    : 'résultat indisponible ou invalide'
  return new UsbDiagnosticError(
    `Contrôle USB en lecture seule ${mode} : ${reason}. ` +
      `(code=${code}, killed=${killed}, signal=${signal}, elapsedMs=${elapsedMs ?? 'unknown'}, timeoutMs=${HELPER_TIMEOUT_MS}, stderrFormat=${stderrFormat}). Aucun réglage USB modifié.`
  )
}

/** Read only. Never invokes adb.exe or starts/replaces the shared ADB server. */
async function readUsbEnrollmentState(
  mode: 'Discover' | 'Status',
  device?: UsbEnrollmentDevice
): Promise<UsbEnrollmentReport> {
  const startedAt = Date.now()
  try {
    const selection = device
      ? ` -DeviceSerial ${quotePowerShellLiteral(device.serial)} -InstanceId ${quotePowerShellLiteral(device.instanceId)}`
      : ''
    const script = `$ProgressPreference='SilentlyContinue'; [Console]::OutputEncoding=New-Object Text.UTF8Encoding($false); & ${quotePowerShellLiteral(resolveUsbEnrollmentHelper())} -Mode ${mode}${selection}`
    let output: string
    try {
      const { stdout } = await execFileAsync(getPowerShellPath(), encodedPowerShell(script), {
        windowsHide: true,
        timeout: HELPER_TIMEOUT_MS,
        maxBuffer: 1024 * 1024,
        encoding: 'utf8'
      })
      output = stdout
    } catch (error) {
      const stdout = (error as { stdout?: unknown }).stdout
      if (
        typeof stdout !== 'string' ||
        !stdout
          .trim()
          .replace(/^\uFEFF/, '')
          .startsWith('{')
      )
        throw error
      output = stdout
    }
    const report = parseUsbEnrollmentReport(output)
    if (report.mode !== mode)
      throw new Error('Le diagnostic USB ne correspond pas à la lecture demandée.')
    if (
      device &&
      report.success &&
      (report.devices?.length !== 1 ||
        report.devices[0].serial !== device.serial ||
        report.devices[0].instanceId.toUpperCase() !== device.instanceId.toUpperCase())
    ) {
      throw new Error('Le diagnostic USB ne correspond pas au DeskThing sélectionné.')
    }
    return report
  } catch (error) {
    throw diagnosticError(mode, error, Date.now() - startedAt)
  }
}

export const discoverDeskThingUsb = (): Promise<UsbEnrollmentReport> =>
  readUsbEnrollmentState('Discover')
export const readDeskThingUsbStatus = (device: UsbEnrollmentDevice): Promise<UsbEnrollmentReport> =>
  readUsbEnrollmentState('Status', device)

export interface UsbEnrollmentReconciliation {
  pending: boolean
  report?: UsbEnrollmentReport
}

/** Inspect only an existing report; never repeat an elevation request. */
export async function reconcilePendingUsbEnrollment(
  device: UsbEnrollmentDevice
): Promise<UsbEnrollmentReconciliation | undefined> {
  const operation = pendingEnrollments.get(enrollmentKey(device))
  if (!operation) return undefined
  try {
    const report = parseUsbEnrollmentReport(await readFile(operation.reportPath, 'utf8'))
    assertEnrollmentReportCorrelation(report, operation.device, operation.backupPath)
    pendingEnrollments.delete(enrollmentKey(device))
    return { pending: false, report }
  } catch {
    // Missing, partial or unrelated output cannot prove that an elevated child
    // ended. Leave the operation pending rather than retrying or asking a replug.
    return { pending: true }
  }
}

export function buildElevatedEnrollmentScript(
  helperPath: string,
  device: UsbEnrollmentDevice,
  backupPath: string,
  reportPath: string,
  powerShellPath: string
): string {
  if (!canPrepareUsbDevice(device)) {
    throw new Error('Ce périphérique n’est pas identifié sans ambiguïté comme un DeskThing.')
  }
  const inner = [
    "$ErrorActionPreference='Stop'",
    `& ${quotePowerShellLiteral(helperPath)} -Mode Enroll -DeviceSerial ${quotePowerShellLiteral(device.serial)} -InstanceId ${quotePowerShellLiteral(device.instanceId)} -BackupPath ${quotePowerShellLiteral(backupPath)} -ReportPath ${quotePowerShellLiteral(reportPath)}`,
    'exit $LASTEXITCODE'
  ].join('; ')
  const encoded = Buffer.from(inner, 'utf16le').toString('base64')
  // The elevated child receives an encoded, literal-quoted command; no device
  // value is interpreted by a command shell. Only a per-process execution policy
  // is used. Windows UAC remains the authority for the registry mutation.
  return `$ErrorActionPreference='Stop'; $child=Start-Process -FilePath ${quotePowerShellLiteral(powerShellPath)} -ArgumentList @('-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-EncodedCommand','${encoded}') -Verb RunAs -WindowStyle Hidden -Wait -PassThru; exit $child.ExitCode`
}

/** Called only after the monitor's explicit setup dialog has been accepted. */
export async function enrollDeskThingUsb(
  device: UsbEnrollmentDevice
): Promise<UsbEnrollmentReport> {
  const existing = await reconcilePendingUsbEnrollment(device)
  if (existing?.report) return existing.report
  if (existing?.pending)
    throw new Error(
      'Une configuration USB de ce DeskThing est encore sans résultat confirmé. EVO ne la relancera pas pendant cette session.'
    )
  const helper = resolveUsbEnrollmentHelper()
  const helperInfo = await lstat(helper)
  if (!helperInfo.isFile() || helperInfo.isSymbolicLink())
    throw new Error('Le composant USB doit être un fichier local normal.')
  const directory = path.join(app.getPath('userData'), 'usb-isolation')
  await mkdir(directory, { recursive: true })
  const operationId = randomUUID()
  const backupPath = path.join(directory, `backup-${operationId}.json`)
  const reportPath = path.join(directory, `enrollment-${operationId}.json`)
  const script = buildElevatedEnrollmentScript(
    helper,
    device,
    backupPath,
    reportPath,
    getPowerShellPath()
  )
  pendingEnrollments.set(enrollmentKey(device), { device, backupPath, reportPath })
  let processError: unknown
  try {
    await execFileAsync(getPowerShellPath(), encodedPowerShell(script), {
      windowsHide: true,
      timeout: ENROLLMENT_TIMEOUT_MS,
      maxBuffer: 256 * 1024,
      encoding: 'utf8'
    })
  } catch (error) {
    // In particular, timing out this non-elevated wrapper does not prove that
    // the already authorized elevated process has stopped.
    processError = error
  }
  try {
    const report = parseUsbEnrollmentReport(await readFile(reportPath, 'utf8'))
    assertEnrollmentReportCorrelation(report, device, backupPath)
    pendingEnrollments.delete(enrollmentKey(device))
    return report
  } catch (reportError) {
    // Reconcile device state in read-only mode. Even a prepared GUID does not
    // establish the helper's final outcome: it could still be verifying/rolling
    // back. The monitor waits for the final correlated report before replugging.
    let statusNote =
      'Le contrôle USB en lecture seule n’a pas permis de confirmer la fin de l’opération.'
    try {
      const status = await readDeskThingUsbStatus(device)
      if (status.success)
        statusNote =
          'L’état USB a été contrôlé en lecture seule, mais cela ne confirme pas encore la fin de l’opération.'
    } catch {
      /* The pending state must survive an unavailable diagnostic. */
    }
    const message = isEnrollmentTimeout(processError)
      ? 'Le délai de configuration USB a été dépassé. La demande Windows peut encore être en cours.'
      : 'Le résultat de la configuration USB n’a pas pu être confirmé ; EVO ne considère pas l’opération comme annulée.'
    throw new Error(
      `${message} ${statusNote} Aucune nouvelle demande Windows ni instruction de rebranchement ne sera lancée automatiquement tant que le résultat reste incertain.`,
      { cause: processError || reportError }
    )
  }
}

export type EnrollmentNoticeKind = 'reconnect' | 'unverified' | 'error' | 'ready' | 'diagnostic'

export interface UsbEnrollmentMonitorDependencies {
  discover: () => Promise<UsbEnrollmentReport>
  enroll: (device: UsbEnrollmentDevice) => Promise<UsbEnrollmentReport>
  confirm: (device: UsbEnrollmentDevice) => Promise<boolean>
  notify: (kind: EnrollmentNoticeKind, message: string, detail: string) => Promise<void>
  log: (message: string, error?: unknown) => void
  reconcilePending?: (
    device: UsbEnrollmentDevice
  ) => Promise<UsbEnrollmentReconciliation | undefined>
}

/** One read-only scan at a time; each unit can request UAC once per app session. */
export class UsbEnrollmentMonitor {
  private timer?: NodeJS.Timeout
  private running = false
  private inFlight = false
  private generation = 0
  private readonly prompted = new Set<string>()
  private readonly notices = new Set<string>()
  private readonly waitingForReconnect = new Set<string>()
  private lastError = ''
  private diagnosticFailures = 0
  private nextDiagnosticAt = 0

  constructor(
    private readonly dependencies: UsbEnrollmentMonitorDependencies,
    private readonly intervalMs = 30_000
  ) {}

  start(): void {
    if (this.running) return
    this.running = true
    this.generation++
    this.timer = setInterval(() => {
      void this.scan()
    }, this.intervalMs)
    this.timer.unref?.()
    void this.scan()
  }

  stop(): void {
    this.running = false
    this.generation++
    if (this.timer) clearInterval(this.timer)
    this.timer = undefined
    // Do not kill an already authorized elevated operation partway through a
    // registry write. It owns its safe rollback/report lifecycle independently.
  }

  private async noticeOnce(
    key: string,
    kind: EnrollmentNoticeKind,
    message: string,
    detail: string
  ): Promise<void> {
    if (this.notices.has(key)) return
    this.notices.add(key)
    await this.dependencies.notify(kind, message, detail)
  }

  private async requestReconnect(device: UsbEnrollmentDevice): Promise<void> {
    const key = device.instanceId.toUpperCase()
    this.waitingForReconnect.add(key)
    await this.noticeOnce(
      `${key}:reconnect`,
      'reconnect',
      'La connexion USB dédiée est préparée.',
      `Débranche puis rebranche uniquement le DeskThing ${device.serial}, une seule fois, d’abord sur la même prise USB. Ne débranche pas le dock ni les autres appareils. EVO vérifiera ensuite la connexion automatiquement. Cette étape active la configuration Windows ; elle n’est pas demandée à chaque démarrage.`
    )
  }

  private async deferDiagnostic(error: unknown): Promise<void> {
    this.diagnosticFailures = Math.min(this.diagnosticFailures + 1, DIAGNOSTIC_RETRY_LIMIT)
    const retryDelay =
      this.diagnosticFailures < DIAGNOSTIC_RETRY_LIMIT
        ? this.intervalMs * this.diagnosticFailures
        : DIAGNOSTIC_COOLDOWN_MS
    this.nextDiagnosticAt = Date.now() + retryDelay
    this.dependencies.log(
      `Contrôle USB en lecture seule différé (${this.diagnosticFailures}/${DIAGNOSTIC_RETRY_LIMIT}) ; nouvel essai dans ${retryDelay / 1000} s.`,
      diagnosticError('Discover', error)
    )
    if (this.diagnosticFailures < DIAGNOSTIC_RETRY_LIMIT) return
    try {
      await this.noticeOnce(
        'diagnostic:unavailable',
        'diagnostic',
        'La vérification USB est indisponible.',
        'EVO réessaiera en arrière-plan. Ce contrôle ne modifie aucun réglage USB et ne lance aucune demande Windows. Il ne signifie pas que le DeskThing est déconnecté et ne nécessite pas de le redémarrer.'
      )
    } catch {
      this.dependencies.log('Le message non bloquant de diagnostic USB n’a pas pu être affiché.')
    }
  }

  async scan(): Promise<void> {
    if (!this.running || this.inFlight || Date.now() < this.nextDiagnosticAt) return
    this.inFlight = true
    const generation = this.generation
    const isCurrent = (): boolean => this.running && generation === this.generation
    try {
      let report: UsbEnrollmentReport
      try {
        report = await this.dependencies.discover()
        if (!report.success) throw diagnosticError('Discover', undefined)
      } catch (error) {
        if (isCurrent()) await this.deferDiagnostic(error)
        return
      }
      if (!isCurrent()) return
      this.diagnosticFailures = 0
      this.nextDiagnosticAt = 0
      this.notices.delete('diagnostic:unavailable')
      this.lastError = ''
      for (const device of report.devices || []) {
        if (!isCurrent()) return
        const key = device.instanceId.toUpperCase()
        const reconciliation = await this.dependencies.reconcilePending?.(device)
        if (!isCurrent()) return
        if (reconciliation?.pending) continue
        if (reconciliation?.report) {
          this.prompted.add(key)
          if (!reconciliation.report.success) {
            throw new Error(
              reconciliation.report.error ||
                'La configuration USB s’est terminée avec une erreur ; consulte les rapports conservés dans les données d’EVO.'
            )
          }
          if (reconciliation.report.physicalReconnectRequired) {
            await this.requestReconnect(device)
            continue
          }
        }
        if (device.activeIsolationVerified) {
          if (this.waitingForReconnect.delete(key)) {
            await this.noticeOnce(
              `${key}:ready`,
              'ready',
              'La connexion USB dédiée est active.',
              `Le DeskThing ${device.serial} utilise maintenant l’interface USB d’EVO. Cette vérification concerne le pilote ADB Windows natif.`
            )
          }
          continue
        }
        if (device.physicalReconnectRequired) {
          await this.requestReconnect(device)
          continue
        }
        if (!canPrepareUsbDevice(device)) {
          await this.noticeOnce(
            `${key}:unverified`,
            'unverified',
            'Un appareil USB doit encore être identifié.',
            'EVO n’a pas pu identifier ce périphérique comme un DeskThing unique et prêt. Vérifie qu’il est allumé et branché avec son câble de données. Aucun appareil non identifié ne sera modifié ; les identités ambiguës et les firmwares non reconnus sont refusés. EVO ne démarre ni ne redémarre le serveur partagé.'
          )
          continue
        }
        if (this.prompted.has(key)) continue
        this.prompted.add(key)
        const accepted = await this.dependencies.confirm(device)
        if (!accepted || !isCurrent()) continue
        this.dependencies.log(
          `Préparation de l’interface USB dédiée pour le DeskThing ${device.serial}.`
        )
        const enrolled = await this.dependencies.enroll(device)
        if (!isCurrent()) return
        if (!enrolled.success) {
          const recovery = enrolled.manualRecoveryRequired
            ? ' Une vérification manuelle est nécessaire avant un nouvel essai ; la sauvegarde est conservée dans les données d’EVO.'
            : enrolled.rollbackSucceeded
              ? ' Le réglage précédent a été restauré.'
              : ''
          throw new Error(
            (enrolled.error || enrolled.reportError || 'Configuration USB non confirmée.') +
              recovery
          )
        }
        if (enrolled.physicalReconnectRequired) await this.requestReconnect(device)
      }
    } catch (error) {
      if (!isCurrent()) return
      const message = error instanceof Error ? error.message : String(error)
      if (message !== this.lastError) {
        this.lastError = message
        this.dependencies.log('La préparation USB nécessite une vérification.', error)
        try {
          await this.noticeOnce(
            `error:${message}`,
            'error',
            'La connexion USB dédiée n’a pas pu être préparée.',
            message
          )
        } catch (notificationError) {
          this.dependencies.log(
            'Le message de configuration USB n’a pas pu être affiché.',
            notificationError
          )
        }
      }
    } finally {
      this.inFlight = false
    }
  }
}

let monitor: UsbEnrollmentMonitor | undefined

export function startUsbEnrollmentMonitor(): void {
  if (process.platform !== 'win32' || monitor) return
  monitor = new UsbEnrollmentMonitor({
    discover: discoverDeskThingUsb,
    enroll: enrollDeskThingUsb,
    reconcilePending: reconcilePendingUsbEnrollment,
    confirm: async (device) => {
      const result = await dialog.showMessageBox({
        type: 'question',
        title: 'DeskThing Evo — première connexion USB',
        message: `Préparer la connexion dédiée du DeskThing ${device.serial} ?`,
        detail:
          'EVO modifiera uniquement l’interface ADB de ce DeskThing, après autorisation Windows. Aucun téléphone ni dock ne sera redémarré. Il faudra ensuite débrancher/rebrancher uniquement le DeskThing une fois. Le fonctionnement reste en ADB USB. Cette séparation concerne les serveurs utilisant le pilote Windows natif ; elle ne garantit pas l’exclusion d’un autre serveur configuré en libusb.',
        buttons: ['Préparer la connexion', 'Plus tard'],
        defaultId: 0,
        cancelId: 1,
        noLink: true
      })
      return result.response === 0
    },
    notify: async (kind, message, detail) => {
      // A background read failure is not an enrollment failure. Never fall back
      // to a modal dialog when system notifications are unavailable.
      if (kind === 'diagnostic') {
        if (Notification.isSupported()) {
          new Notification({ title: `DeskThing Evo — ${message}`, body: detail }).show()
        }
        return
      }
      if ((kind === 'ready' || kind === 'unverified') && Notification.isSupported()) {
        new Notification({ title: `DeskThing Evo — ${message}`, body: detail }).show()
        return
      }
      await dialog.showMessageBox({
        type: kind === 'error' ? 'warning' : 'info',
        title: 'DeskThing Evo — connexion USB',
        message,
        detail,
        buttons: ['Compris'],
        noLink: true
      })
    },
    log: (message, error) => {
      if (error) logger.warn(message, { source: 'usbEnrollment', error: error as Error })
      else logger.info(message, { source: 'usbEnrollment' })
    }
  })
  monitor.start()
}

export function stopUsbEnrollmentMonitor(): void {
  monitor?.stop()
  monitor = undefined
}
