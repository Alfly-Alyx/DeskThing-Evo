import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ spawn: vi.fn() }))
vi.mock('node:child_process', () => ({ spawn: mocks.spawn }))

import {
  AdbOwnerInspector,
  OWNER_INSPECTION_SCRIPT
} from '../../../src/main/services/adbOwnerInspector'

class ChildFixture extends EventEmitter {
  stdout = new PassThrough()
  stderr = new PassThrough()
  stdin = Object.assign(new EventEmitter(), {
    writable: true,
    write: vi.fn((_data: string, callback: (error?: Error) => void) => {
      callback()
      return true
    }),
    end: vi.fn()
  })
  killed = false
  kill = vi.fn(() => {
    this.killed = true
    return true
  })
  answer(value: string): void {
    this.stdout.write(value)
  }
  close(code: number | null = 0, signal: NodeJS.Signals | null = null): void {
    this.emit('close', code, signal)
  }
}

const owner = {
  pid: 125,
  executablePath: 'C:\\User Data\\EVO\\evo-adb.exe',
  creationDate: '2026-09-06T13:36:34.2519390Z',
  localAddress: '127.0.0.1'
}
let inspector: AdbOwnerInspector
let children: ChildFixture[]
const flush = async (): Promise<void> => {
  for (let i = 0; i < 12; i++) await Promise.resolve()
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers()
  children = []
  mocks.spawn.mockImplementation(() => {
    const child = new ChildFixture()
    children.push(child)
    return child
  })
  inspector = new AdbOwnerInspector()
})
afterEach(() => {
  inspector.stop()
  children.forEach((child) => child.close())
  vi.clearAllTimers()
  vi.useRealTimers()
})

describe('persistent private ADB owner inspector transport', () => {
  it('starts lazily and runs only the fixed read-only script in a hidden system PowerShell', async () => {
    expect(mocks.spawn).not.toHaveBeenCalled()
    const result = inspector.inspect()
    await flush()
    expect(mocks.spawn).toHaveBeenCalledOnce()
    const [executable, args, options] = mocks.spawn.mock.calls[0]
    expect(executable).toMatch(
      /[\\/]System32[\\/]WindowsPowerShell[\\/]v1\.0[\\/]powershell\.exe$/i
    )
    expect(args).toEqual(['-NoProfile', '-NonInteractive', '-Command', OWNER_INSPECTION_SCRIPT])
    expect(options).toEqual({ windowsHide: true, stdio: 'pipe' })
    expect(children[0].stdin.write.mock.calls[0][0]).toBe('owner\n')
    children[0].answer('null\n')
    await expect(result).resolves.toEqual({ stdout: 'null' })
  })

  it('reuses the shell but runs a fresh query for every sequential request', async () => {
    for (const value of [owner, { ...owner, pid: 126 }, null]) {
      const result = inspector.inspect()
      await flush()
      children[0].answer(`${JSON.stringify(value)}\n`)
      await expect(result).resolves.toEqual({ stdout: JSON.stringify(value) })
    }
    expect(mocks.spawn).toHaveBeenCalledOnce()
    expect(children[0].stdin.write).toHaveBeenCalledTimes(3)
  })

  it('serializes simultaneous callers without sharing or caching their answers', async () => {
    const first = inspector.inspect()
    const second = inspector.inspect()
    await flush()
    expect(children[0].stdin.write).toHaveBeenCalledOnce()
    children[0].answer(`${JSON.stringify(owner)}\n`)
    await expect(first).resolves.toEqual({ stdout: JSON.stringify(owner) })
    await flush()
    expect(children[0].stdin.write).toHaveBeenCalledTimes(2)
    const replacement = JSON.stringify({ ...owner, pid: 999 })
    children[0].answer(`${replacement}\n`)
    await expect(second).resolves.toEqual({ stdout: replacement })
  })

  it('assembles fragmented UTF-8 output and leaves the BOM for strict owner parsing', async () => {
    const result = inspector.inspect()
    await flush()
    const response = `\uFEFF${JSON.stringify({ ...owner, executablePath: 'C:\\Évo\\evo-adb.exe' })}\r\n`
    const bytes = Buffer.from(response)
    const split = bytes.indexOf(Buffer.from('É')) + 1
    children[0].stdout.write(bytes.subarray(0, split))
    children[0].stdout.write(bytes.subarray(split))
    await expect(result).resolves.toEqual({ stdout: response.slice(0, -1) })
  })

  it.each([41, 42, 43, 44, 45])(
    'preserves PowerShell refusal code %s and never accepts partial stdout',
    async (code) => {
      const result = expect(inspector.inspect()).rejects.toMatchObject({ code })
      await flush()
      children[0].answer('{"pid":125')
      children[0].close(code)
      await result
      expect(children[0].stdin.write).toHaveBeenCalledOnce()
    }
  )

  it('refuses two responses emitted for one query', async () => {
    const result = expect(inspector.inspect()).rejects.toMatchObject({
      code: 'INVALID_INSPECTION_OUTPUT'
    })
    await flush()
    children[0].answer(`${JSON.stringify(owner)}\nnull\n`)
    await result
    expect(children[0].kill).toHaveBeenCalledOnce()
  })

  it('refuses oversized stdout before accepting a line', async () => {
    const result = expect(inspector.inspect()).rejects.toMatchObject({
      code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER'
    })
    await flush()
    children[0].answer('a'.repeat(256 * 1024 + 1))
    await result
    expect(children[0].kill).toHaveBeenCalledOnce()
  })

  it('times out only its helper and waits for close before a replacement starts', async () => {
    const first = expect(inspector.inspect()).rejects.toMatchObject({
      code: 'ETIMEDOUT',
      killed: true,
      signal: 'SIGTERM'
    })
    await flush()
    await vi.advanceTimersByTimeAsync(29_999)
    expect(children[0].kill).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    await first
    expect(children[0].kill).toHaveBeenCalledOnce()
    const next = inspector.inspect()
    await flush()
    expect(mocks.spawn).toHaveBeenCalledOnce()
    // Late output/exit from the retiring helper must not validate a new check.
    children[0].answer(`${JSON.stringify(owner)}\n`)
    children[0].emit('exit', 0, null)
    await flush()
    expect(mocks.spawn).toHaveBeenCalledOnce()
    children[0].close(0)
    await flush()
    expect(mocks.spawn).toHaveBeenCalledTimes(2)
    children[0].answer('null\n')
    children[0].stdin.emit('error', Object.assign(new Error('late'), { code: 'EPIPE' }))
    children[1].answer(`${JSON.stringify({ ...owner, pid: 777 })}\n`)
    await expect(next).resolves.toEqual({ stdout: JSON.stringify({ ...owner, pid: 777 }) })
    expect(children[1].kill).not.toHaveBeenCalled()
  })

  it('fails closed instead of spawning a second helper if the old one never closes', async () => {
    const first = expect(inspector.inspect()).rejects.toMatchObject({ code: 'ETIMEDOUT' })
    await flush()
    await vi.advanceTimersByTimeAsync(30_000)
    await first
    const next = expect(inspector.inspect()).rejects.toMatchObject({
      code: 'INSPECTOR_STILL_RUNNING'
    })
    await vi.advanceTimersByTimeAsync(2_000)
    await next
    expect(mocks.spawn).toHaveBeenCalledOnce()
  })

  it.each(['callback', 'throw', 'event'])(
    'handles stdin %s errors without retaining the request',
    async (mode) => {
      const error = Object.assign(new Error('broken pipe'), { code: 'EPIPE' })
      mocks.spawn.mockImplementationOnce(() => {
        const child = new ChildFixture()
        children.push(child)
        if (mode === 'callback')
          child.stdin.write.mockImplementation((_data, callback) => {
            callback(error)
            return false
          })
        if (mode === 'throw')
          child.stdin.write.mockImplementation(() => {
            throw error
          })
        return child
      })
      const result = expect(inspector.inspect()).rejects.toMatchObject({ code: 'EPIPE' })
      await flush()
      if (mode === 'event') children[0].stdin.emit('error', error)
      await result
      expect(children[0].kill).toHaveBeenCalledOnce()
      expect(vi.getTimerCount()).toBe(0)
    }
  )

  it('recovers after child startup errors once the old child is closed', async () => {
    const result = expect(inspector.inspect()).rejects.toMatchObject({ code: 'ENOENT' })
    await flush()
    children[0].emit('error', Object.assign(new Error('missing shell'), { code: 'ENOENT' }))
    children[0].close(null)
    await result
    const next = inspector.inspect()
    await flush()
    children[1].answer('null\n')
    await expect(next).resolves.toEqual({ stdout: 'null' })
  })

  it('stops pending and queued work and never starts again after application shutdown', async () => {
    const first = expect(inspector.inspect()).rejects.toMatchObject({ code: 'INSPECTOR_STOPPED' })
    const queued = expect(inspector.inspect()).rejects.toMatchObject({ code: 'INSPECTOR_STOPPED' })
    await flush()
    inspector.stop()
    await Promise.all([first, queued])
    await expect(inspector.inspect()).rejects.toMatchObject({ code: 'INSPECTOR_STOPPED' })
    expect(children[0].kill).toHaveBeenCalledOnce()
    expect(mocks.spawn).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
  })
})
