import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ exec: vi.fn(), spawn: vi.fn() }))
vi.mock('electron', () => ({ app: { getPath: () => 'C:/User Data/EVO' } }))
vi.mock('node:child_process', () => ({
  execFile: Object.assign(vi.fn(), {
    [Symbol.for('nodejs.util.promisify.custom')]: mocks.exec
  }),
  spawn: mocks.spawn
}))
vi.mock('../../../src/main/services/adbOwnerInspector', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/main/services/adbOwnerInspector')>()),
  inspectPrivateAdbOwner: mocks.exec
}))

import {
  AdbOwnerInspectionError,
  assertOwnedAdbServer,
  getPrivateAdbOwner
} from '../../../src/main/services/adbIsolation'
import { OWNER_INSPECTION_SCRIPT } from '../../../src/main/services/adbOwnerInspector'

const executablePath = 'C:\\User Data\\EVO\\adb-isolation\\reviewed\\evo-adb.exe'
const owner = {
  pid: 125,
  executablePath,
  creationDate: '2026-09-06T13:36:34.2519390Z',
  localAddress: '127.0.0.1'
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.exec.mockReset().mockResolvedValue({ stdout: JSON.stringify(owner), stderr: '' })
})
afterEach(() => vi.useRealTimers())

describe('fresh read-only private ADB owner inspection', () => {
  it('queries fresh native IPv4/IPv6 listeners and process identity using read-only handles', async () => {
    await expect(getPrivateAdbOwner()).resolves.toEqual(owner)
    expect(mocks.exec).toHaveBeenCalledOnce()
    const script = OWNER_INSPECTION_SCRIPT
    expect(script).toContain('GetExtendedTcpTable')
    expect(script).toContain('PRIVATE_PORT = 5038')
    expect(script).toContain('AppendListeners(rows, AF_INET)')
    expect(script).toContain('AppendListeners(rows, AF_INET6)')
    expect(script).toContain('PROCESS_QUERY_LIMITED_INFORMATION = 0x1000')
    expect(script).toContain('QueryFullProcessImageNameW(process, 0, imageName, ref capacity)')
    expect(script).toContain('GetProcessTimes(process, out created, out exited, out kernel, out user)')
    expect(script).not.toMatch(/Get-CimInstance|Get-NetTCPConnection|5037|start-server|kill-server|Stop-Process|Restart-|PROCESS_TERMINATE|TerminateProcess|SetTcpEntry/)
    expect(mocks.spawn).not.toHaveBeenCalled()
  })

  it.each(['null', '\uFEFFnull\r\n', ' \nnull\n '])('accepts only a successful JSON null as an absent listener', async (stdout) => {
    mocks.exec.mockResolvedValue({ stdout })
    await expect(getPrivateAdbOwner()).resolves.toBeNull()
    expect(mocks.exec).toHaveBeenCalledOnce()
    expect(mocks.spawn).not.toHaveBeenCalled()
  })

  it('accepts the PowerShell UTF-8 BOM before a valid owner', async () => {
    mocks.exec.mockResolvedValue({ stdout: `\uFEFF${JSON.stringify(owner)}\r\n` })
    await expect(getPrivateAdbOwner()).resolves.toEqual(owner)
  })

  it('never caches a previously accepted owner or process generation', async () => {
    const replacement = { ...owner, pid: owner.pid + 1, creationDate: '2026-09-06T14:00:00.0000000Z' }
    mocks.exec
      .mockResolvedValueOnce({ stdout: JSON.stringify(owner) })
      .mockResolvedValueOnce({ stdout: JSON.stringify(replacement) })
      .mockRejectedValueOnce(Object.assign(new Error('query failed'), { code: 41 }))
    await expect(getPrivateAdbOwner()).resolves.toEqual(owner)
    await expect(getPrivateAdbOwner()).resolves.toEqual(replacement)
    await expect(getPrivateAdbOwner()).rejects.toBeInstanceOf(AdbOwnerInspectionError)
    expect(mocks.exec).toHaveBeenCalledTimes(3)
  })

  it('still refuses a foreign executable without a retry or process operation', async () => {
    mocks.exec.mockResolvedValue({ stdout: JSON.stringify({ ...owner, executablePath: 'C:\\Other\\adb.exe' }) })
    const actual = await getPrivateAdbOwner()
    expect(() => assertOwnedAdbServer(actual!, executablePath)).toThrow('autre processus')
    expect(mocks.exec).toHaveBeenCalledOnce()
    expect(mocks.spawn).not.toHaveBeenCalled()
  })

  it.each([
    '', 'undefined', 'false', '0', '"null"', '[]', '[null]', '{}', '{',
    `${JSON.stringify(owner)}\nnull`,
    JSON.stringify({ ...owner, pid: 0 }),
    JSON.stringify({ ...owner, pid: 1.5 }),
    JSON.stringify({ ...owner, pid: 0x1_0000_0000 }),
    JSON.stringify({ ...owner, pid: '125' }),
    JSON.stringify({ ...owner, executablePath: 'evo-adb.exe' }),
    JSON.stringify({ ...owner, executablePath: `${executablePath}\n` }),
    JSON.stringify({ ...owner, executablePath: null }),
    JSON.stringify({ ...owner, creationDate: '' }),
    JSON.stringify({ ...owner, creationDate: 'yesterday' }),
    JSON.stringify({ ...owner, creationDate: '2026-99-06T00:00:00Z' }),
    JSON.stringify({ ...owner, creationDate: true }),
    JSON.stringify({ ...owner, localAddress: '0.0.0.0' }),
    JSON.stringify({ ...owner, localAddress: '::1' }),
    JSON.stringify({ ...owner, localAddress: 127 }),
    JSON.stringify({ ...owner, extra: 'unrecognized' })
  ])('fails closed without retrying malformed/ambiguous output %#', async (stdout) => {
    mocks.exec.mockResolvedValue({ stdout })
    await expect(getPrivateAdbOwner()).rejects.toThrow('reason=invalid-output')
    expect(mocks.exec).toHaveBeenCalledOnce()
    expect(mocks.spawn).not.toHaveBeenCalled()
  })

  it.each([41, 42, 43, 45, 1, 'EACCES', 'ENOENT', 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER'])('does not retry non-transient failure %s or accept its partial stdout', async (code) => {
    mocks.exec.mockRejectedValue(Object.assign(new Error('unsafe PowerShell command'), { code, stdout: 'null', stderr: '#< CLIXML' }))
    await expect(getPrivateAdbOwner()).rejects.toBeInstanceOf(AdbOwnerInspectionError)
    expect(mocks.exec).toHaveBeenCalledOnce()
    expect(mocks.spawn).not.toHaveBeenCalled()
  })

  it.each(['ETIMEDOUT', 44])('retries only once after a delay for transient failure %s', async (code) => {
    vi.useFakeTimers()
    mocks.exec.mockRejectedValueOnce(Object.assign(new Error('transient'), { code }))
    const result = getPrivateAdbOwner()
    await vi.advanceTimersByTimeAsync(749)
    expect(mocks.exec).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(1)
    await expect(result).resolves.toEqual(owner)
    expect(mocks.exec).toHaveBeenCalledTimes(2)
    expect(mocks.spawn).not.toHaveBeenCalled()
  })

  it('recognizes the timeout termination used by execFile on Windows', async () => {
    vi.useFakeTimers()
    mocks.exec.mockImplementationOnce(async () => {
      vi.setSystemTime(Date.now() + 30_000)
      throw Object.assign(new Error('raw command'), { code: null, killed: true, signal: 'SIGTERM' })
    })
    const result = getPrivateAdbOwner()
    await vi.advanceTimersByTimeAsync(750)
    await expect(result).resolves.toEqual(owner)
    expect(mocks.exec).toHaveBeenCalledTimes(2)
  })

  it('does not retry an early termination with no evidence of timeout', async () => {
    mocks.exec.mockRejectedValue(Object.assign(new Error('raw command'), { killed: true, signal: 'SIGTERM' }))
    await expect(getPrivateAdbOwner()).rejects.toBeInstanceOf(AdbOwnerInspectionError)
    expect(mocks.exec).toHaveBeenCalledOnce()
  })

  it('never overrides a structural refusal with timeout-like process metadata', async () => {
    vi.useFakeTimers()
    mocks.exec.mockImplementation(async () => {
      vi.setSystemTime(Date.now() + 30_000)
      throw Object.assign(new Error('ambiguous'), { code: 42, killed: true, signal: 'SIGTERM' })
    })
    await expect(getPrivateAdbOwner()).rejects.toThrow('reason=ambiguous-listener')
    expect(mocks.exec).toHaveBeenCalledOnce()
  })

  it('bounds repeated timeouts and retains sanitized diagnostics for both attempts', async () => {
    vi.useFakeTimers()
    mocks.exec.mockRejectedValue(Object.assign(new Error('powershell -Command SECRET_RAW_COMMAND'), {
      code: 'ETIMEDOUT', killed: true, signal: 'SIGTERM', stderr: '#< CLIXML SECRET_STDERR', stdout: 'SECRET_STDOUT'
    }))
    const result = getPrivateAdbOwner().then(
      () => { throw new Error('Expected inspection to fail') },
      (error: unknown) => error as AdbOwnerInspectionError
    )
    await vi.advanceTimersByTimeAsync(750)
    const error = await result
    expect(error).toBeInstanceOf(AdbOwnerInspectionError)
    expect(error).toMatchObject({ code: 'ETIMEDOUT', killed: true, signal: 'SIGTERM', timeoutMs: 30_000, elapsedMs: 750 })
    expect(error.attempts).toHaveLength(2)
    expect(error.message).toContain('essai=1/2')
    expect(error.message).toContain('essai=2/2')
    expect(error.message).toContain('code=ETIMEDOUT, killed=true, signal=SIGTERM')
    expect(error.message).not.toMatch(/SECRET|powershell|CLIXML/)
    expect(error.cause).toBeUndefined()
    expect(mocks.exec).toHaveBeenCalledTimes(2)
    expect(mocks.spawn).not.toHaveBeenCalled()
  })

  it('does not expose untrusted diagnostic fields or the raw error to the journal', async () => {
    mocks.exec.mockRejectedValue({ code: 'SECRET; script', killed: 'SECRET', signal: 'SECRET', stderr: 'SECRET' })
    const error = await getPrivateAdbOwner().then(
      () => { throw new Error('Expected inspection to fail') },
      (value: unknown) => value as AdbOwnerInspectionError
    )
    expect(error).toBeInstanceOf(AdbOwnerInspectionError)
    expect(error.message).not.toContain('SECRET')
    expect(error).toMatchObject({ code: 'unknown', killed: undefined, signal: 'unknown' })
    expect(mocks.exec).toHaveBeenCalledOnce()
  })
})
