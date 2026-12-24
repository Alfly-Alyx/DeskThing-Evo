import { beforeEach, describe, expect, it, vi } from 'vitest'
import path from 'node:path'
import { createHash } from 'node:crypto'

const mock = vi.hoisted(() => ({
  files: new Map<string, Buffer>(), links: new Set<string>(),
  mkdir: vi.fn(), lstat: vi.fn(), readFile: vi.fn(), writeFile: vi.fn(), rename: vi.fn(), unlink: vi.fn(),
  derive: vi.fn(), exec: vi.fn(), spawn: vi.fn(), connect: vi.fn()
}))
vi.mock('electron', () => ({ app: { getPath: () => 'C:/User Data/EVO' } }))
vi.mock('node:fs/promises', () => ({
  mkdir: mock.mkdir, lstat: mock.lstat, readFile: mock.readFile, writeFile: mock.writeFile, stat: vi.fn(),
  rename: mock.rename, unlink: mock.unlink
}))
vi.mock('node:child_process', () => ({ execFile: mock.exec, spawn: mock.spawn }))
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
    }, hashAdbFile: hash, derivePrivateAdb: mock.derive
  }
})
const source = path.resolve('C:/Apps/EVO/resources/win')
const outputHash = createHash('sha256').update(Buffer.from('private-adb-fixture')).digest('hex')
const output = path.join('C:/User Data/EVO', 'adb-isolation', `35.0.1-${outputHash.slice(0, 16)}`)
const key = (value: unknown): string => path.resolve(String(value)).toLowerCase()

beforeEach(() => {
  vi.resetModules()
  vi.clearAllMocks()
  mock.files.clear()
  mock.links.clear()
  for (const [name, bytes] of Object.entries({
    'adb.exe': Buffer.from('original-adb-fixture'),
    'AdbWinApi.dll': Buffer.from('api-fixture'),
    'AdbWinUsbApi.dll': Buffer.from('usb-api-fixture')
  })) mock.files.set(key(path.join(source, name)), bytes)
  mock.mkdir.mockResolvedValue(undefined)
  mock.lstat.mockImplementation(async (filename: string) => {
    const k = key(filename)
    const isDirectory = k === key(output) || key(output).startsWith(k.endsWith(path.sep) ? k : k + path.sep)
    if (!isDirectory && !mock.files.has(k) && !mock.links.has(k))
      throw Object.assign(new Error('missing file'), { code: 'ENOENT' })
    return { isSymbolicLink: () => mock.links.has(k) }
  })
  mock.rename.mockImplementation(async (from: string, to: string) => {
    const bytes = mock.files.get(key(from))
    if (!bytes) throw Object.assign(new Error('missing file'), { code: 'ENOENT' })
    mock.files.delete(key(from))
    mock.files.set(key(to), bytes)
  })
  mock.unlink.mockImplementation(async (filename: string) => { mock.files.delete(key(filename)) })
  mock.readFile.mockImplementation(async (filename: string) => {
    const bytes = mock.files.get(key(filename))
    if (!bytes) throw Object.assign(new Error('missing file'), { code: 'ENOENT' })
    return bytes
  })
  mock.writeFile.mockImplementation(async (filename: string, bytes: Buffer, options: { flag: string }) => {
    if (options.flag !== 'wx') throw new Error('Writes must be create-new only')
    if (mock.files.has(key(filename))) throw Object.assign(new Error('exists'), { code: 'EEXIST' })
    mock.files.set(key(filename), Buffer.from(bytes))
  })
  mock.derive.mockImplementation(() => Buffer.from('private-adb-fixture'))
})

describe('local private ADB bundle preparation', () => {
  it('writes only the versioned user-data derivative, never source files or server state', async () => {
    const originals = new Map(mock.files)
    const { prepareIsolatedAdbBundle } = await import('../../../src/main/services/adbIsolation')
    await expect(prepareIsolatedAdbBundle(source)).resolves.toEqual({ adbPath: path.join(output, 'evo-adb.exe'), execPath: output })
    expect(mock.writeFile).toHaveBeenCalledTimes(4)
    for (const [filename, bytes] of originals) expect(mock.files.get(filename)).toEqual(bytes)
    for (const [filename, , options] of mock.writeFile.mock.calls) {
      expect(key(filename).startsWith(key(output) + path.sep)).toBe(true)
      expect(options).toEqual({ flag: 'wx' })
    }
    expect(mock.derive).toHaveBeenCalledExactlyOnceWith(Buffer.from('original-adb-fixture'))
    expect(mock.exec).not.toHaveBeenCalled()
    expect(mock.spawn).not.toHaveBeenCalled()
    expect(mock.connect).not.toHaveBeenCalled()
  })
  it('records source/output hashes and honest local-derivative provenance', async () => {
    const { prepareIsolatedAdbBundle } = await import('../../../src/main/services/adbIsolation')
    await prepareIsolatedAdbBundle(source)
    const manifest = JSON.parse(mock.files.get(key(path.join(output, 'evo-adb-manifest.json')))!.toString())
    expect(manifest.schemaVersion).toBe(1)
    expect(manifest.interfaceGuid).toBe('{A3E947AF-6E98-4B0C-9D86-38D91B97E1C2}')
    expect(manifest.sha256['evo-adb.exe']).toBe(outputHash)
    expect(manifest.sourceSha256['adb.exe']).toBe(createHash('sha256').update(Buffer.from('original-adb-fixture')).digest('hex'))
    expect(manifest.provenance).toContain('Not signed by Google')
    expect(manifest.backend).toContain('localhost:5038')
  })
  it.each(['adb.exe', 'AdbWinApi.dll', 'AdbWinUsbApi.dll'])('writes nothing for altered source %s', async (filename) => {
    mock.files.set(key(path.join(source, filename)), Buffer.from('unreviewed bytes'))
    const { prepareIsolatedAdbBundle } = await import('../../../src/main/services/adbIsolation')
    await expect(prepareIsolatedAdbBundle(source)).rejects.toThrow(`Composant ADB source incompatible : ${filename}`)
    expect(mock.writeFile).not.toHaveBeenCalled()
  })
  it('fails closed on a missing source DLL', async () => {
    mock.files.delete(key(path.join(source, 'AdbWinApi.dll')))
    const { prepareIsolatedAdbBundle } = await import('../../../src/main/services/adbIsolation')
    await expect(prepareIsolatedAdbBundle(source)).rejects.toThrow('missing file')
    expect(mock.writeFile).not.toHaveBeenCalled()
  })
  it.each([output, path.dirname(output)])('refuses linked destination/ancestor %s before reading source bytes', async (directory) => {
    mock.links.add(key(directory))
    const { prepareIsolatedAdbBundle } = await import('../../../src/main/services/adbIsolation')
    await expect(prepareIsolatedAdbBundle(source)).rejects.toThrow('ne peut pas être un lien')
    expect(mock.readFile).not.toHaveBeenCalled()
    expect(mock.writeFile).not.toHaveBeenCalled()
  })
  it('leaves no truncated executable when the computer stops during the first preparation', async () => {
    const { prepareIsolatedAdbBundle } = await import('../../../src/main/services/adbIsolation')
    mock.rename.mockRejectedValueOnce(Object.assign(new Error('power cut'), { code: 'EIO' }))
    await expect(prepareIsolatedAdbBundle(source)).rejects.toThrow('power cut')
    expect(mock.files.has(key(path.join(output, 'evo-adb.exe')))).toBe(false)
    expect([...mock.files.keys()].some((name) => name.endsWith('.tmp'))).toBe(false)
    vi.resetModules()
    const retry = await import('../../../src/main/services/adbIsolation')
    await expect(retry.prepareIsolatedAdbBundle(source)).resolves.toBeTruthy()
    expect(mock.files.get(key(path.join(output, 'evo-adb.exe')))?.toString()).toBe('private-adb-fixture')
  })
  it('accepts an identical existing bundle without overwriting it', async () => {
    const first = await import('../../../src/main/services/adbIsolation')
    await first.prepareIsolatedAdbBundle(source)
    const contents = new Map(mock.files)
    vi.resetModules()
    const second = await import('../../../src/main/services/adbIsolation')
    await expect(second.prepareIsolatedAdbBundle(source)).resolves.toBeTruthy()
    expect(mock.files).toEqual(contents)
  })
  it('never replaces a different existing executable', async () => {
    mock.files.set(key(path.join(output, 'evo-adb.exe')), Buffer.from('existing user file'))
    const { prepareIsolatedAdbBundle } = await import('../../../src/main/services/adbIsolation')
    await expect(prepareIsolatedAdbBundle(source)).rejects.toThrow('ne correspond pas')
    expect(mock.files.get(key(path.join(output, 'evo-adb.exe')))?.toString()).toBe('existing user file')
    expect(mock.writeFile).not.toHaveBeenCalled()
  })
  it('rejects a symlink file even when its contents match', async () => {
    const filename = path.join(output, 'evo-adb.exe')
    mock.files.set(key(filename), Buffer.from('private-adb-fixture'))
    mock.links.add(key(filename))
    const { prepareIsolatedAdbBundle } = await import('../../../src/main/services/adbIsolation')
    await expect(prepareIsolatedAdbBundle(source)).rejects.toThrow('ne correspond pas')
  })
  it('does not treat a write-permission error as a matching existing file', async () => {
    mock.writeFile.mockRejectedValue(Object.assign(new Error('denied'), { code: 'EACCES' }))
    const { prepareIsolatedAdbBundle } = await import('../../../src/main/services/adbIsolation')
    await expect(prepareIsolatedAdbBundle(source)).rejects.toThrow('denied')
  })
  it('coalesces preparation and permits a retry after failure', async () => {
    const filename = key(path.join(source, 'AdbWinApi.dll'))
    mock.files.set(filename, Buffer.from('unreviewed bytes'))
    const { prepareIsolatedAdbBundle } = await import('../../../src/main/services/adbIsolation')
    const first = prepareIsolatedAdbBundle(source)
    expect(prepareIsolatedAdbBundle(source)).toBe(first)
    await expect(first).rejects.toThrow('source incompatible')
    mock.files.set(filename, Buffer.from('api-fixture'))
    await expect(prepareIsolatedAdbBundle(source)).resolves.toBeTruthy()
  })
})
