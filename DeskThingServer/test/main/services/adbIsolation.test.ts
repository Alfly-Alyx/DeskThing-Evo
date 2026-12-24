import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest'
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import path from 'node:path'

const mock = vi.hoisted(() => ({
  files: new Map<string, Buffer>(), mtime: 1,
  stat: vi.fn(), readFile: vi.fn(), exec: vi.fn(), spawn: vi.fn(), connect: vi.fn()
}))
vi.mock('electron', () => ({ app: { getPath: () => 'C:/User Data/EVO' } }))
vi.mock('node:fs/promises', () => ({ stat: mock.stat, readFile: mock.readFile, lstat: vi.fn(), mkdir: vi.fn(), writeFile: vi.fn() }))
vi.mock('node:child_process', () => ({
  execFile: Object.assign(vi.fn(), { [Symbol.for('nodejs.util.promisify.custom')]: mock.exec }), spawn: mock.spawn
}))
vi.mock('../../../src/main/services/adbOwnerInspector', () => ({
  inspectPrivateAdbOwner: mock.exec
}))
vi.mock('node:net', () => ({ default: { createConnection: mock.connect } }))
vi.mock('../../../src/main/services/adbBundle', async () => {
  const { createHash } = await import('node:crypto')
  const hash = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex')
  return {
    EVO_ADB_HASH: hash(Buffer.from('private-adb-fixture')),
    ADB_SOURCE_HASHES: {
      'adb.exe': hash(Buffer.from('original-adb-fixture')),
      'AdbWinApi.dll': hash(Buffer.from('api-fixture')),
      'AdbWinUsbApi.dll': hash(Buffer.from('usb-api-fixture'))
    }, hashAdbFile: hash, derivePrivateAdb: vi.fn(() => Buffer.from('private-adb-fixture'))
  }
})

const directory = path.resolve('C:/User Data/EVO/adb-isolation/reviewed')
const executablePath = path.join(directory, 'evo-adb.exe')
const owner = { pid: 25, executablePath, creationDate: '2026-09-06T00:00:00Z', localAddress: '127.0.0.1' }
const options = { adbPath: executablePath, execPath: directory, env: { ADB_LIBUSB: '0', ADB_MDNS_AUTO_CONNECT: '0' } }
const key = (value: unknown): string => path.resolve(String(value)).toLowerCase()
const hash = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex')
const manifestPath = path.join(directory, 'evo-adb-manifest.json')
class FakeSocket extends EventEmitter {
  setTimeout = vi.fn()
  destroy = vi.fn()
  write = vi.fn((request: Buffer) => {
    const payload = Buffer.from(this.payload)
    const response = Buffer.concat([Buffer.from(`OKAY${payload.length.toString(16).padStart(4, '0')}`), payload])
    queueMicrotask(() => this.emit('data', response))
    return request.length
  })
  constructor(public payload = 'shell_v2,cmd') { super() }
}
let socket: FakeSocket
let child: EventEmitter & { kill: ReturnType<typeof vi.fn> }

beforeEach(() => {
  vi.resetModules()
  vi.clearAllMocks()
  mock.files.clear()
  mock.mtime = 1
  const binaries: Record<string, Buffer> = {
    'evo-adb.exe': Buffer.from('private-adb-fixture'),
    'AdbWinApi.dll': Buffer.from('api-fixture'),
    'AdbWinUsbApi.dll': Buffer.from('usb-api-fixture')
  }
  for (const [name, bytes] of Object.entries(binaries)) mock.files.set(key(path.join(directory, name)), bytes)
  mock.files.set(key(manifestPath), Buffer.from(JSON.stringify({
    schemaVersion: 1, interfaceGuid: '{A3E947AF-6E98-4B0C-9D86-38D91B97E1C2}',
    sha256: Object.fromEntries(Object.entries(binaries).map(([name, bytes]) => [name, hash(bytes)]))
  })))
  mock.readFile.mockImplementation(async (filename: string, encoding?: string) => {
    const contents = mock.files.get(key(filename))
    if (!contents) throw Object.assign(new Error('missing file'), { code: 'ENOENT' })
    return encoding ? contents.toString(encoding as BufferEncoding) : contents
  })
  mock.stat.mockImplementation(async (filename: string) => {
    const contents = mock.files.get(key(filename))
    if (!contents) throw Object.assign(new Error('missing file'), { code: 'ENOENT' })
    return { size: contents.length, mtimeMs: mock.mtime }
  })
  mock.exec.mockResolvedValue({ stdout: JSON.stringify(owner), stderr: '' })
  socket = new FakeSocket()
  mock.connect.mockImplementation(() => { queueMicrotask(() => socket.emit('connect')); return socket })
  child = Object.assign(new EventEmitter(), { kill: vi.fn() })
  mock.spawn.mockImplementation(() => { queueMicrotask(() => child.emit('exit', 0)); return child })
})
afterEach(() => { vi.useRealTimers() })

describe('private ADB ownership', () => {
  it('accepts only the exact expected executable, case-insensitive on Windows', async () => {
    const { assertOwnedAdbServer } = await import('../../../src/main/services/adbIsolation')
    expect(() => assertOwnedAdbServer(owner, executablePath)).not.toThrow()
    expect(() => assertOwnedAdbServer({ ...owner, executablePath: executablePath.toUpperCase() }, executablePath)).not.toThrow()
  })
  it.each([
    { ...owner, executablePath: 'C:/AndroLink/adb.exe' }, { ...owner, localAddress: '0.0.0.0' },
    { ...owner, localAddress: '::1' }, { ...owner, pid: 0 }, { ...owner, pid: 1.5 },
    { ...owner, pid: Number.NaN }, { ...owner, creationDate: '' }
  ])('refuses unrelated or unidentified owners', async (candidate) => {
    const { assertOwnedAdbServer } = await import('../../../src/main/services/adbIsolation')
    expect(() => assertOwnedAdbServer(candidate, executablePath)).toThrow()
  })
})

describe('private ADB readiness refuses unsafe fallbacks', () => {
  it('verifies bundle/owner then queries only the native5038 server', async () => {
    const { ensureIsolatedAdbReady } = await import('../../../src/main/services/adbIsolation')
    await ensureIsolatedAdbReady(options)
    expect(mock.stat).toHaveBeenCalledTimes(4)
    expect(mock.spawn).not.toHaveBeenCalled()
    expect(mock.connect).toHaveBeenCalledExactlyOnceWith({ host: '127.0.0.1', port: 5038 })
    expect(socket.write.mock.calls[0][0].toString()).toBe('0012host:host-features')
    expect(socket.destroy).toHaveBeenCalledOnce()
  })
  it('rejects a stock adb path before any server/file operation', async () => {
    const { ensureIsolatedAdbReady } = await import('../../../src/main/services/adbIsolation')
    await expect(ensureIsolatedAdbReady({ ...options, adbPath: path.join(directory, 'adb.exe') })).rejects.toThrow('evo-adb.exe')
    expect(mock.stat).not.toHaveBeenCalled()
    expect(mock.exec).not.toHaveBeenCalled()
    expect(mock.spawn).not.toHaveBeenCalled()
  })
  it('never overwrites or kills another process occupying5038', async () => {
    mock.exec.mockResolvedValue({ stdout: JSON.stringify({ ...owner, executablePath: 'C:/AndroLink/adb.exe' }) })
    const { ensureIsolatedAdbReady } = await import('../../../src/main/services/adbIsolation')
    await expect(ensureIsolatedAdbReady(options)).rejects.toThrow('autre processus')
    expect(mock.spawn).not.toHaveBeenCalled()
    expect(mock.connect).not.toHaveBeenCalled()
    expect(mock.exec).toHaveBeenCalledOnce()
  })
  it('starts only the private executable on5038, then rechecks its owner', async () => {
    mock.exec.mockResolvedValueOnce({ stdout: 'null' }).mockResolvedValueOnce({ stdout: JSON.stringify(owner) })
    const { ensureIsolatedAdbReady } = await import('../../../src/main/services/adbIsolation')
    await ensureIsolatedAdbReady(options)
    expect(mock.spawn).toHaveBeenCalledExactlyOnceWith(executablePath, ['-P', '5038', 'start-server'], {
      cwd: directory, env: options.env, windowsHide: true, stdio: 'ignore'
    })
    expect(mock.exec).toHaveBeenCalledTimes(2)
    expect(mock.connect).toHaveBeenCalledExactlyOnceWith({ host: '127.0.0.1', port: 5038 })
  })
  it('fails closed if an unrelated process wins the private startup race', async () => {
    mock.exec.mockResolvedValueOnce({ stdout: 'null' }).mockResolvedValueOnce({ stdout: JSON.stringify({ ...owner, executablePath: 'C:/Other/adb.exe' }) })
    const { ensureIsolatedAdbReady } = await import('../../../src/main/services/adbIsolation')
    await expect(ensureIsolatedAdbReady(options)).rejects.toThrow('autre processus')
    expect(mock.spawn).toHaveBeenCalledOnce()
    expect(mock.connect).not.toHaveBeenCalled()
    expect(child.kill).not.toHaveBeenCalled()
  })
  it('rejects a zero startup exit when no private listener appears', async () => {
    mock.exec.mockResolvedValue({ stdout: 'null' })
    const { ensureIsolatedAdbReady } = await import('../../../src/main/services/adbIsolation')
    await expect(ensureIsolatedAdbReady(options)).rejects.toThrow('ne possède pas son port')
    expect(mock.spawn).toHaveBeenCalledOnce()
    expect(mock.connect).not.toHaveBeenCalled()
  })
  it.each(['exit', 'error'])('has no5037 fallback after private start %s failure', async (failure) => {
    mock.exec.mockResolvedValue({ stdout: 'null' })
    mock.spawn.mockImplementation(() => {
      queueMicrotask(() => failure === 'exit' ? child.emit('exit', 1) : child.emit('error', new Error('Spawn refused')))
      return child
    })
    const { ensureIsolatedAdbReady } = await import('../../../src/main/services/adbIsolation')
    await expect(ensureIsolatedAdbReady(options)).rejects.toThrow()
    expect(mock.spawn).toHaveBeenCalledOnce()
    expect(mock.spawn.mock.calls[0][1]).toEqual(['-P', '5038', 'start-server'])
    expect(mock.connect).not.toHaveBeenCalled()
    expect(mock.exec).toHaveBeenCalledOnce()
  })
  it('times out only its own startup child, without a shared-server operation', async () => {
    vi.useFakeTimers()
    mock.exec.mockResolvedValue({ stdout: 'null' })
    mock.spawn.mockImplementation(() => child)
    const { ensureIsolatedAdbReady } = await import('../../../src/main/services/adbIsolation')
    const result = expect(ensureIsolatedAdbReady(options)).rejects.toThrow('dépassé le délai')
    await vi.advanceTimersByTimeAsync(8001)
    await result
    expect(child.kill).toHaveBeenCalledOnce()
    expect(mock.spawn).toHaveBeenCalledOnce()
    expect(mock.connect).not.toHaveBeenCalled()
  })
  it('rejects private libusb instead of falling back to the shared server', async () => {
    socket.payload = 'shell_v2,libusb,cmd'
    const { ensureIsolatedAdbReady } = await import('../../../src/main/services/adbIsolation')
    await expect(ensureIsolatedAdbReady(options)).rejects.toThrow('pilote Windows natif')
    expect(mock.connect).toHaveBeenCalledExactlyOnceWith({ host: '127.0.0.1', port: 5038 })
    expect(mock.spawn).not.toHaveBeenCalled()
  })
  it('coalesces readiness and permits a subsequent retry after failure', async () => {
    mock.exec.mockRejectedValueOnce(new Error('Cannot inspect owner'))
    const { ensureIsolatedAdbReady } = await import('../../../src/main/services/adbIsolation')
    const first = ensureIsolatedAdbReady(options)
    expect(ensureIsolatedAdbReady(options)).toBe(first)
    await expect(first).rejects.toThrow('contrôle en lecture seule du propriétaire ADB privé')
    await ensureIsolatedAdbReady(options)
    expect(mock.exec).toHaveBeenCalledTimes(2)
  })
})

describe('frozen private server recovery', () => {
  const successor = { ...owner, pid: 26, creationDate: '2026-09-06T01:00:00Z' }
  const reply = (value: unknown) => ({ stdout: JSON.stringify(value) })
  let kill: MockInstance<typeof process.kill>
  let frozen: boolean
  let current: unknown

  beforeEach(() => {
    vi.useFakeTimers()
    frozen = true
    current = owner
    mock.exec.mockImplementation(async () => reply(current))
    mock.connect.mockImplementation(() => {
      const next = new FakeSocket()
      if (frozen) {
        next.setTimeout.mockImplementation((ms: number, callback: () => void) => setTimeout(callback, ms))
        next.write.mockImplementation(() => 0)
      }
      queueMicrotask(() => next.emit('connect'))
      return next
    })
    mock.spawn.mockImplementation(() => {
      current = successor
      frozen = false
      queueMicrotask(() => child.emit('exit', 0))
      return child
    })
    kill = vi.spyOn(process, 'kill').mockImplementation(() => { current = null; return true })
  })
  afterEach(() => { kill.mockRestore() })

  const attempt = async (recovery = {}): Promise<string> => {
    const { ensureIsolatedAdbReady } = await import('../../../src/main/services/adbIsolation')
    const result = ensureIsolatedAdbReady(options, recovery).then(() => 'ready', (error: Error) => error.message)
    await vi.advanceTimersByTimeAsync(9_000)
    return result
  }

  it('replaces only its own process after three consecutive timeouts', async () => {
    const onRecovery = vi.fn()
    expect(await attempt({ onRecovery })).toContain('ne répond pas')
    expect(await attempt({ onRecovery })).toContain('ne répond pas')
    expect(kill).not.toHaveBeenCalled()
    expect(await attempt({ onRecovery })).toBe('ready')
    expect(kill).toHaveBeenCalledExactlyOnceWith(owner.pid, 'SIGKILL')
    expect(mock.spawn).toHaveBeenCalledOnce()
    expect(mock.spawn.mock.calls[0][1]).toEqual(['-P', '5038', 'start-server'])
    expect(mock.connect.mock.calls.every(([target]) => target.port === 5038)).toBe(true)
    expect(onRecovery).toHaveBeenCalledTimes(2)
    const { getIsolatedAdbGeneration } = await import('../../../src/main/services/adbIsolation')
    expect(getIsolatedAdbGeneration()).toBe(`26:${successor.creationDate}`)
  })
  it('forgets earlier timeouts once the server answers', async () => {
    await attempt(); await attempt()
    frozen = false
    expect(await attempt()).toBe('ready')
    frozen = true
    await attempt(); await attempt()
    expect(kill).not.toHaveBeenCalled()
  })
  it('does not transfer timeouts to a different server process', async () => {
    await attempt(); await attempt()
    current = successor
    await attempt()
    expect(kill).not.toHaveBeenCalled()
  })
  it('limits automatic replacements to one per minute', async () => {
    mock.spawn.mockImplementation(() => {
      current = successor
      queueMicrotask(() => child.emit('exit', 0))
      return child
    })
    for (let i = 0; i < 6; i++) await attempt()
    expect(kill).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(60_000)
    await attempt()
    expect(kill).toHaveBeenCalledTimes(2)
  })
  it('recovers at once for an explicit restart', async () => {
    expect(await attempt({ recoverNow: true })).toBe('ready')
    expect(kill).toHaveBeenCalledExactlyOnceWith(owner.pid, 'SIGKILL')
  })
  it('never kills when the port changed hands before the replacement', async () => {
    mock.exec.mockResolvedValueOnce(reply(owner))
    current = { ...owner, pid: 99, executablePath: 'C:/AndroLink/adb.exe' }
    expect(await attempt({ recoverNow: true })).toContain('autre processus')
    expect(kill).not.toHaveBeenCalled()
    expect(mock.spawn).not.toHaveBeenCalled()
  })
  it('does not start a second server while the frozen one survives', async () => {
    kill.mockImplementation(() => true)
    expect(await attempt({ recoverNow: true })).toContain('ne s’est pas arrêté')
    expect(mock.spawn).not.toHaveBeenCalled()
  })
  it('never kills for an invalid reply or a refused connection', async () => {
    mock.connect.mockImplementation(() => {
      const next = new FakeSocket()
      queueMicrotask(() => next.emit('error', new Error('read ECONNRESET')))
      return next
    })
    for (let i = 0; i < 4; i++) expect(await attempt({ recoverNow: true })).toContain('ECONNRESET')
    expect(kill).not.toHaveBeenCalled()
  })
})

describe('private bundle verification', () => {
  it('rejects a missing DLL before inspecting a server', async () => {
    mock.files.delete(key(path.join(directory, 'AdbWinUsbApi.dll')))
    const { ensureIsolatedAdbReady } = await import('../../../src/main/services/adbIsolation')
    await expect(ensureIsolatedAdbReady(options)).rejects.toThrow('missing file')
    expect(mock.exec).not.toHaveBeenCalled()
  })
  it.each([
    { schemaVersion: 2 }, { interfaceGuid: '{F72FE0D4-CBCB-407D-8814-9ED673D0DD6B}' },
    { sha256: {} }, { sha256: { 'evo-adb.exe': 'a'.repeat(64) } }
  ])('rejects incompatible or unpinned manifests', async (changes) => {
    const manifest = JSON.parse(mock.files.get(key(manifestPath))!.toString())
    mock.files.set(key(manifestPath), Buffer.from(JSON.stringify({ ...manifest, ...changes })))
    const { ensureIsolatedAdbReady } = await import('../../../src/main/services/adbIsolation')
    await expect(ensureIsolatedAdbReady(options)).rejects.toThrow()
    expect(mock.exec).not.toHaveBeenCalled()
    expect(mock.spawn).not.toHaveBeenCalled()
  })
  it('rejects changed binary bytes even with a pinned manifest', async () => {
    mock.files.set(key(executablePath), Buffer.from('modified-private-adb'))
    const { ensureIsolatedAdbReady } = await import('../../../src/main/services/adbIsolation')
    await expect(ensureIsolatedAdbReady(options)).rejects.toThrow('a été modifié')
    expect(mock.exec).not.toHaveBeenCalled()
  })
  it('always restats files and rehashes after a modification stamp changes', async () => {
    const { ensureIsolatedAdbReady } = await import('../../../src/main/services/adbIsolation')
    await ensureIsolatedAdbReady(options)
    const reads = mock.readFile.mock.calls.length
    await ensureIsolatedAdbReady(options)
    expect(mock.stat).toHaveBeenCalledTimes(8)
    expect(mock.readFile).toHaveBeenCalledTimes(reads)
    mock.mtime++
    mock.files.set(key(path.join(directory, 'AdbWinApi.dll')), Buffer.from('altered-dll'))
    await expect(ensureIsolatedAdbReady(options)).rejects.toThrow('a été modifié')
    expect(mock.readFile.mock.calls.length).toBeGreaterThan(reads)
  })
})

describe('read-only ADB smart socket', () => {
  it('handles fragmented responses without starting or inspecting server processes', async () => {
    socket.write.mockImplementation(() => {
      queueMicrotask(() => { socket.emit('data', Buffer.from('OK')); socket.emit('data', Buffer.from('AY0003')); socket.emit('data', Buffer.from('abc')) })
      return 0
    })
    const { queryAdbServer } = await import('../../../src/main/services/adbIsolation')
    await expect(queryAdbServer(5037, 'host:devices-l')).resolves.toBe('abc')
    expect(socket.write.mock.calls[0][0].toString()).toBe('000ehost:devices-l')
    expect(mock.spawn).not.toHaveBeenCalled()
    expect(mock.exec).not.toHaveBeenCalled()
  })
  it.each(['FAIL0006denied', 'WHAT0000', 'OKAYZZZZ'])('refuses invalid reply %s without server startup', async (response) => {
    socket.write.mockImplementation(() => { queueMicrotask(() => socket.emit('data', Buffer.from(response))); return 0 })
    const { queryAdbServer } = await import('../../../src/main/services/adbIsolation')
    await expect(queryAdbServer(5038, 'host:version')).rejects.toThrow()
    expect(socket.destroy).toHaveBeenCalledOnce()
    expect(mock.spawn).not.toHaveBeenCalled()
  })
})
