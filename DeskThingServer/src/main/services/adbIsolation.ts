import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { app } from 'electron'
import { ADB_SOURCE_HASHES, derivePrivateAdb, EVO_ADB_HASH, hashAdbFile } from './adbBundle'
import net from 'node:net'
import path from 'node:path'
import { inspectPrivateAdbOwner } from './adbOwnerInspector'

export const EVO_ADB_PORT = 5038
export const EVO_USB_GUID = '{A3E947AF-6E98-4B0C-9D86-38D91B97E1C2}'

export interface IsolatedAdbOptions {
  adbPath: string
  execPath: string
  env: NodeJS.ProcessEnv
}

export interface AdbServerOwner {
  pid: number
  executablePath: string
  creationDate: string
  localAddress: string
}

interface AdbManifest {
  schemaVersion: number
  interfaceGuid: string
  sha256: Record<string, string>
}

let preparation: Promise<{ adbPath: string; execPath: string }> | undefined

/**
 * Creates a file that did not exist, so that it is either complete or absent.
 * Writing the target directly could leave a truncated evo-adb.exe after a
 * power cut; the next start would then refuse it for ever as "different".
 */
async function writeNewFileWhole(target: string, bytes: Buffer): Promise<void> {
  const exists = await lstat(target).then(
    () => true,
    (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return false
      throw error
    }
  )
  if (exists) throw Object.assign(new Error(`File exists: ${target}`), { code: 'EEXIST' })
  const partial = `${target}.${randomUUID()}.tmp`
  await writeFile(partial, bytes, { flag: 'wx' })
  try {
    await rename(partial, target)
  } catch (error) {
    await unlink(partial).catch(() => undefined)
    throw error
  }
}

/** Keep the distributed originals intact; create the reviewed derivative locally. */
export function prepareIsolatedAdbBundle(
  sourceDirectory: string
): Promise<{ adbPath: string; execPath: string }> {
  if (preparation) return preparation
  preparation = (async () => {
    const execPath = path.join(
      app.getPath('userData'),
      'adb-isolation',
      `35.0.1-${EVO_ADB_HASH.slice(0, 16)}`
    )
    const adbPath = path.join(execPath, 'evo-adb.exe')
    await mkdir(execPath, { recursive: true })
    for (let directory = execPath; ; directory = path.dirname(directory)) {
      if ((await lstat(directory)).isSymbolicLink())
        throw new Error('Le dossier ADB privé ne peut pas être un lien.')
      if (path.dirname(directory) === directory) break
    }
    const outputs: Record<string, Buffer> = {}
    for (const [name, expected] of Object.entries(ADB_SOURCE_HASHES)) {
      const original = await readFile(path.join(sourceDirectory, name))
      if (hashAdbFile(original) !== expected)
        throw new Error(`Composant ADB source incompatible : ${name}`)
      outputs[name === 'adb.exe' ? 'evo-adb.exe' : name] =
        name === 'adb.exe' ? derivePrivateAdb(original) : original
    }
    outputs['evo-adb-manifest.json'] = Buffer.from(
      JSON.stringify(
        {
          schemaVersion: 1,
          interfaceGuid: EVO_USB_GUID,
          sourceVersion: '35.0.1-11580240',
          sourceSha256: ADB_SOURCE_HASHES,
          sha256: Object.fromEntries(
            Object.entries(outputs).map(([name, bytes]) => [name, hashAdbFile(bytes)])
          ),
          provenance:
            'Locally derived by EVO from the unchanged bundled Google ADB 35.0.1. Not signed by Google.',
          changes:
            'Private USB interface GUID; removed terminal Authenticode certificate, security directory and checksum.',
          backend: 'Windows native only; no network discovery; localhost:5038'
        },
        null,
        2
      ) + '\n'
    )
    for (const [name, bytes] of Object.entries(outputs)) {
      const target = path.join(execPath, name)
      try {
        await writeNewFileWhole(target, bytes)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
        if ((await lstat(target)).isSymbolicLink() || !(await readFile(target)).equals(bytes)) {
          throw new Error(
            `Le composant ADB local ne correspond pas à la version attendue : ${name}`
          )
        }
      }
    }
    return { adbPath, execPath }
  })().catch((error) => {
    preparation = undefined
    throw error
  })
  return preparation
}

const normalizePath = (value: string): string => path.resolve(value).toLowerCase()

export function assertOwnedAdbServer(owner: AdbServerOwner, expectedPath: string): void {
  if (
    !Number.isSafeInteger(owner.pid) ||
    owner.pid < 1 ||
    owner.localAddress !== '127.0.0.1' ||
    typeof owner.executablePath !== 'string' ||
    normalizePath(owner.executablePath) !== normalizePath(expectedPath) ||
    !owner.creationDate
  ) {
    throw new Error(
      'Le port ADB privé 5038 appartient à un autre processus. EVO ne le modifiera pas.'
    )
  }
}

const OWNER_INSPECTION_TIMEOUT_MS = 30_000
const OWNER_INSPECTION_RETRY_MS = 750
const OWNER_INSPECTION_ATTEMPTS = 2

interface OwnerInspectionAttempt {
  code: string
  killed: string
  signal: string
  elapsedMs: number
  reason: string
}

/** Safe for the normal application journal: never retain a command or CLIXML. */
export class AdbOwnerInspectionError extends Error {
  readonly timeoutMs = OWNER_INSPECTION_TIMEOUT_MS
  readonly code: string
  readonly killed: boolean | undefined
  readonly signal: string

  constructor(
    readonly attempts: ReadonlyArray<OwnerInspectionAttempt>,
    readonly elapsedMs: number
  ) {
    super(
      'Le contrôle en lecture seule du propriétaire ADB privé 5038 est indisponible. ' +
        attempts
          .map(
            (attempt, index) =>
              `(essai=${index + 1}/${OWNER_INSPECTION_ATTEMPTS}, reason=${attempt.reason}, code=${attempt.code}, killed=${attempt.killed}, signal=${attempt.signal}, elapsedMs=${attempt.elapsedMs}, timeoutMs=${OWNER_INSPECTION_TIMEOUT_MS})`
          )
          .join(' ') +
        ' Aucun serveur ADB démarré, arrêté ou remplacé par ce contrôle.'
    )
    this.name = 'AdbOwnerInspectionError'
    const lastAttempt = attempts.at(-1)
    this.code = lastAttempt?.code || 'unknown'
    this.killed =
      lastAttempt?.killed === 'true' ? true : lastAttempt?.killed === 'false' ? false : undefined
    this.signal = lastAttempt?.signal || 'unknown'
  }
}

function ownerInspectionAttempt(
  error: unknown,
  elapsedMs: number,
  invalidOutput = false
): OwnerInspectionAttempt {
  const details =
    typeof error === 'object' && error !== null
      ? (error as Record<string, unknown>)
      : {}
  const code =
    typeof details.code === 'number' && Number.isSafeInteger(details.code)
      ? String(details.code)
      : typeof details.code === 'string' && /^[A-Z0-9_]{1,40}$/i.test(details.code)
        ? details.code
        : 'unknown'
  const reasons: Record<string, string> = {
    '41': 'windows-query-unavailable',
    '42': 'ambiguous-listener',
    '43': 'non-private-address',
    '44': 'process-disappeared',
    '45': 'unidentified-process'
  }
  return {
    code,
    killed: typeof details.killed === 'boolean' ? String(details.killed) : 'unknown',
    signal:
      typeof details.signal === 'string' && /^SIG[A-Z0-9]{1,20}$/.test(details.signal)
        ? details.signal
        : 'unknown',
    elapsedMs: Math.max(0, elapsedMs),
    reason: invalidOutput ? 'invalid-output' : reasons[code] || 'process-query-failed'
  }
}

function parsePrivateAdbOwner(stdout: string): AdbServerOwner | null {
  const owner: unknown = JSON.parse(stdout.trim().replace(/^\uFEFF/, ''))
  if (owner === null) return null
  if (typeof owner !== 'object' || Array.isArray(owner)) throw new Error('Invalid owner')
  const candidate = owner as Record<string, unknown>
  if (
    Object.keys(candidate).sort().join(',') !==
      'creationDate,executablePath,localAddress,pid' ||
    typeof candidate.pid !== 'number' ||
    !Number.isSafeInteger(candidate.pid) ||
    candidate.pid < 1 ||
    candidate.pid > 0xffffffff ||
    candidate.localAddress !== '127.0.0.1' ||
    typeof candidate.executablePath !== 'string' ||
    !path.win32.isAbsolute(candidate.executablePath) ||
    /[\r\n\0]/.test(candidate.executablePath) ||
    candidate.executablePath.trim() !== candidate.executablePath ||
    typeof candidate.creationDate !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,7})?(?:Z|[+-]\d{2}:\d{2})$/.test(
      candidate.creationDate
    ) ||
    !Number.isFinite(Date.parse(candidate.creationDate))
  ) {
    throw new Error('Invalid owner')
  }
  return candidate as unknown as AdbServerOwner
}

/** Read the kernel listener and its process, never start/stop an existing server. */
export async function getPrivateAdbOwner(): Promise<AdbServerOwner | null> {
  const attempts: OwnerInspectionAttempt[] = []
  const inspectionStartedAt = Date.now()
  for (let attempt = 0; attempt < OWNER_INSPECTION_ATTEMPTS; attempt++) {
    const startedAt = Date.now()
    let stdout: string
    try {
      const result = await inspectPrivateAdbOwner()
      stdout = result.stdout
    } catch (error) {
      const diagnostic = ownerInspectionAttempt(error, Date.now() - startedAt)
      attempts.push(diagnostic)
      // Only retry an observed process-exit race or a timeout. Unknown Windows
      // errors, permissions, ambiguity and malformed data always fail closed.
      const transient =
        diagnostic.code === '44' ||
        diagnostic.code === 'ETIMEDOUT' ||
        (diagnostic.code === 'unknown' &&
          diagnostic.killed === 'true' &&
          diagnostic.signal === 'SIGTERM' &&
          diagnostic.elapsedMs >= OWNER_INSPECTION_TIMEOUT_MS)
      if (!transient || attempt + 1 === OWNER_INSPECTION_ATTEMPTS)
        throw new AdbOwnerInspectionError(attempts, Date.now() - inspectionStartedAt)
      await new Promise<void>((resolve) => setTimeout(resolve, OWNER_INSPECTION_RETRY_MS))
      continue
    }
    try {
      // Never accept partial stdout from a failed command, and never cache an
      // earlier owner across checks or across retries after its process exits.
      return parsePrivateAdbOwner(stdout)
    } catch {
      attempts.push(ownerInspectionAttempt(undefined, Date.now() - startedAt, true))
      throw new AdbOwnerInspectionError(attempts, Date.now() - inspectionStartedAt)
    }
  }
  throw new AdbOwnerInspectionError(attempts, Date.now() - inspectionStartedAt)
}

/** The socket was accepted or pending, but the server never produced an answer. */
export class AdbServerTimeoutError extends Error {
  constructor() {
    super('Le serveur ADB ne répond pas.')
    this.name = 'AdbServerTimeoutError'
  }
}

/** Smart-socket queries never auto-start or version-replace any ADB server. */
export async function queryAdbServer(
  port: 5037 | 5038,
  service: 'host:devices-l' | 'host:host-features' | 'host:version'
): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host: '127.0.0.1', port })
    let buffer = Buffer.alloc(0)
    let completed = false
    const finish = (error?: Error, result?: string): void => {
      if (completed) return
      completed = true
      socket.destroy()
      if (error) reject(error)
      else resolve(result || '')
    }
    socket.setTimeout(2500, () => finish(new AdbServerTimeoutError()))
    socket.once('connect', () => {
      const bytes = Buffer.from(service, 'utf8')
      socket.write(Buffer.concat([Buffer.from(bytes.length.toString(16).padStart(4, '0')), bytes]))
    })
    socket.on('data', (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk])
      if (buffer.length > 65543) return finish(new Error('Réponse ADB trop grande.'))
      if (buffer.length < 8) return
      const status = buffer.subarray(0, 4).toString()
      const lengthHex = buffer.subarray(4, 8).toString()
      if (!['OKAY', 'FAIL'].includes(status) || !/^[0-9a-f]{4}$/i.test(lengthHex)) {
        return finish(new Error('Le port ne fournit pas une réponse ADB valide.'))
      }
      const length = parseInt(lengthHex, 16)
      if (buffer.length < 8 + length) return
      const payload = buffer.subarray(8, 8 + length).toString('utf8')
      finish(status === 'FAIL' ? new Error(payload) : undefined, payload)
    })
    socket.once('error', (error) => finish(error))
    socket.once('close', () => {
      if (!completed) finish(new Error('La connexion au serveur ADB a été fermée.'))
    })
  })
}

let verifiedBundle: { key: string; stamp: string } | undefined

async function verifyBundle({ adbPath, execPath }: IsolatedAdbOptions): Promise<void> {
  if (
    path.basename(adbPath).toLowerCase() !== 'evo-adb.exe' ||
    normalizePath(path.dirname(adbPath)) !== normalizePath(execPath)
  ) {
    throw new Error('EVO exige son propre composant ADB : evo-adb.exe.')
  }
  const files = ['evo-adb.exe', 'AdbWinApi.dll', 'AdbWinUsbApi.dll', 'evo-adb-manifest.json']
  const stats = await Promise.all(files.map((name) => stat(path.join(execPath, name))))
  const stamp = stats.map((value) => `${value.size}:${value.mtimeMs}`).join('|')
  if (verifiedBundle?.key === normalizePath(adbPath) && verifiedBundle.stamp === stamp) return
  const manifest = JSON.parse(
    await readFile(path.join(execPath, 'evo-adb-manifest.json'), 'utf8')
  ) as AdbManifest
  if (manifest.schemaVersion !== 1 || manifest.interfaceGuid !== EVO_USB_GUID) {
    throw new Error('Le manifeste du composant ADB privé est incompatible.')
  }
  for (const name of files.slice(0, 3)) {
    const expected = manifest.sha256[name]
    if (typeof expected !== 'string' || !/^[0-9a-f]{64}$/i.test(expected))
      throw new Error(`Empreinte ADB manquante : ${name}`)
    const pinned = name === 'evo-adb.exe' ? EVO_ADB_HASH : ADB_SOURCE_HASHES[name]
    if (expected !== pinned) throw new Error(`Version ADB locale non autorisée : ${name}`)
    const actual = createHash('sha256')
      .update(await readFile(path.join(execPath, name)))
      .digest('hex')
    if (actual !== expected.toLowerCase())
      throw new Error(`Le composant ADB privé a été modifié : ${name}`)
  }
  verifiedBundle = { key: normalizePath(adbPath), stamp }
}

async function startPrivateServer(options: IsolatedAdbOptions): Promise<void> {
  // Do not pass -H, even localhost: ADB then refuses to start a local daemon.
  await new Promise<void>((resolve, reject) => {
    const child = spawn(options.adbPath, ['-P', String(EVO_ADB_PORT), 'start-server'], {
      cwd: options.execPath,
      env: options.env,
      windowsHide: true,
      stdio: 'ignore'
    })
    const timer = setTimeout(() => {
      child.kill() // This exact command child only, never all adb.exe processes.
      reject(new Error('Le démarrage du serveur ADB privé a dépassé le délai.'))
    }, 8000)
    child.once('error', (error) => {
      clearTimeout(timer)
      reject(error)
    })
    child.once('exit', (code) => {
      clearTimeout(timer)
      if (code === 0) resolve()
      else reject(new Error(`Échec du démarrage du serveur ADB privé (${code}).`))
    })
  })
}

let readiness: Promise<void> | undefined
let isolatedAdbGeneration: string | undefined

export const getIsolatedAdbGeneration = (): string | undefined => isolatedAdbGeneration

const FROZEN_SERVER_TIMEOUTS = 3
const FROZEN_SERVER_COOLDOWN_MS = 60_000
const SERVER_EXIT_TIMEOUT_MS = 5_000
const SERVER_EXIT_POLL_MS = 100

let frozenServer: { generation: string; timeouts: number } | undefined
let lastRecoveryAt: number | undefined

export interface AdbRecoveryOptions {
  /** Explicit user restart: one unanswered query is enough, without cooldown. */
  recoverNow?: boolean
  onRecovery?: (message: string) => void
}

const ownerGeneration = (owner: AdbServerOwner): string => `${owner.pid}:${owner.creationDate}`

async function startOwnedServer(options: IsolatedAdbOptions): Promise<AdbServerOwner> {
  await startPrivateServer(options)
  const owner = await getPrivateAdbOwner()
  if (!owner) throw new Error('Le serveur ADB privé ne possède pas son port.')
  assertOwnedAdbServer(owner, options.adbPath)
  return owner
}

async function assertNativeBackend(): Promise<void> {
  const features = (await queryAdbServer(EVO_ADB_PORT, 'host:host-features')).split(',')
  if (features.includes('libusb')) {
    throw new Error(
      'Le serveur privé doit utiliser le pilote Windows natif. Aucun serveur partagé ne sera utilisé.'
    )
  }
}

/** Count only consecutive timeouts of one exact process, never of its successor. */
function shouldRecover(generation: string, recoverNow: boolean): boolean {
  if (frozenServer?.generation !== generation) frozenServer = { generation, timeouts: 0 }
  frozenServer.timeouts++
  if (recoverNow) return true
  return (
    frozenServer.timeouts >= FROZEN_SERVER_TIMEOUTS &&
    (lastRecoveryAt === undefined || Date.now() - lastRecoveryAt >= FROZEN_SERVER_COOLDOWN_MS)
  )
}

/**
 * A frozen server cannot obey kill-server, so end its process. Only the process
 * just re-identified as EVO's own listener on 5038 may be targeted.
 */
async function replaceFrozenServer(
  options: IsolatedAdbOptions,
  generation: string
): Promise<AdbServerOwner> {
  let owner = await getPrivateAdbOwner()
  if (owner) {
    assertOwnedAdbServer(owner, options.adbPath)
    // Another instance already replaced it: use that server, do not kill it.
    if (ownerGeneration(owner) !== generation) return owner
    try {
      process.kill(owner.pid, 'SIGKILL')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error
    }
    const deadline = Date.now() + SERVER_EXIT_TIMEOUT_MS
    do {
      await new Promise<void>((resolve) => setTimeout(resolve, SERVER_EXIT_POLL_MS))
      owner = await getPrivateAdbOwner()
    } while (owner && ownerGeneration(owner) === generation && Date.now() < deadline)
    if (owner) {
      assertOwnedAdbServer(owner, options.adbPath)
      if (ownerGeneration(owner) === generation)
        throw new Error('Le serveur ADB privé figé ne s’est pas arrêté.')
      return owner
    }
  }
  return startOwnedServer(options)
}

/** Only 5038 is managed here. 5037 is never a fallback, not even during recovery. */
export function ensureIsolatedAdbReady(
  options: IsolatedAdbOptions,
  { recoverNow = false, onRecovery }: AdbRecoveryOptions = {}
): Promise<void> {
  if (readiness) return readiness
  readiness = (async () => {
    await verifyBundle(options)
    let owner = await getPrivateAdbOwner()
    if (owner) assertOwnedAdbServer(owner, options.adbPath)
    else owner = await startOwnedServer(options)
    isolatedAdbGeneration = ownerGeneration(owner)
    try {
      await assertNativeBackend()
    } catch (error) {
      if (
        !(error instanceof AdbServerTimeoutError) ||
        !shouldRecover(isolatedAdbGeneration, recoverNow)
      )
        throw error
      lastRecoveryAt = Date.now()
      onRecovery?.(`Serveur ADB privé figé (PID ${owner.pid}) : remplacement en cours.`)
      owner = await replaceFrozenServer(options, isolatedAdbGeneration)
      isolatedAdbGeneration = ownerGeneration(owner)
      await assertNativeBackend()
      onRecovery?.(`Serveur ADB privé relancé (PID ${owner.pid}).`)
    }
    frozenServer = undefined
  })().finally(() => {
    readiness = undefined
  })
  return readiness
}
