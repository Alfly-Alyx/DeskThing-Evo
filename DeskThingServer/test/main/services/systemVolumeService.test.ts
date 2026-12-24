import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { join } from 'node:path'
import { SystemVolumeService } from '../../../src/main/services/music/SystemVolumeService'

const mocks = vi.hoisted(() => ({ spawn: vi.fn(), execFile: vi.fn(), once: vi.fn() }))
vi.mock('node:child_process', () => mocks)
vi.mock('electron', () => ({ app: { getPath: () => 'C:/test/deskthing-evo', once: mocks.once } }))

class FakeChild extends EventEmitter {
  stdout = new PassThrough()
  stderr = new PassThrough()
  stdin = new PassThrough()
  killed = false
  exitCode: number | null = null
  signalCode: string | null = null
  requests: { command: string; repetitions: number; requestId: number }[] = []
  kill = vi.fn(() => {
    this.killed = true
    this.exitCode = 0
    queueMicrotask(() => this.emit('exit', 0))
    return true
  })
  constructor() {
    super()
    this.stdin.on('data', (data) => this.requests.push(JSON.parse(String(data))))
  }
  respond(volume: number | null | undefined, ok = true): void {
    this.stdout.write(
      JSON.stringify({ requestId: this.requests.at(-1)?.requestId, ok, volume }) + '\n'
    )
  }
}

describe('system volume without an audio provider', () => {
  let service: SystemVolumeService
  let bridge: FakeChild
  let publish: ReturnType<typeof vi.fn>
  let loudnessOutput: string
  const serverDirectory = join('C:/test/deskthing-evo', 'apps', 'audio', 'server')

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-09-20T10:00:00Z'))
    vi.stubGlobal('process', { ...process, platform: 'win32' })
    mocks.spawn.mockReset()
    mocks.execFile.mockReset()
    mocks.once.mockReset()
    bridge = new FakeChild()
    publish = vi.fn()
    loudnessOutput = '40 0'
    mocks.spawn.mockReturnValue(bridge)
    mocks.execFile.mockImplementation((_file, _args, _options, callback) => {
      const child = new FakeChild()
      queueMicrotask(() => {
        child.exitCode = 0
        callback(null, loudnessOutput, '')
        child.emit('exit', 0)
      })
      return child
    })
    service = new SystemVolumeService(publish)
  })

  afterEach(async () => {
    const stopped = service.stop()
    await vi.advanceTimersByTimeAsync(0)
    await stopped
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('is dormant until needed and initializes only the installed small volume script', () => {
    expect(mocks.spawn).not.toHaveBeenCalled()
    expect(mocks.execFile).not.toHaveBeenCalled()
    service.initialize()
    expect(mocks.spawn).toHaveBeenCalledExactlyOnceWith(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'RemoteSigned',
        '-File',
        join(serverDirectory, 'windowsVolumeBridge.ps1')
      ],
      { windowsHide: true }
    )
    expect(bridge.requests).toEqual([])
    expect(mocks.execFile).not.toHaveBeenCalled()
  })

  it.each([
    { payload: 998, command: 'volume_down' },
    { payload: 1002, command: 'volume_up' },
    { payload: -1, command: 'volume_mute' }
  ])(
    'preserves payload $payload, native flyout path and actual zero volume',
    async ({ payload, command }) => {
      await service.handleVolume(payload)
      await vi.advanceTimersByTimeAsync(5)
      expect(bridge.requests).toEqual([{ command, repetitions: 1, requestId: 1 }])
      bridge.respond(0)
      await vi.advanceTimersByTimeAsync(0)
      expect(publish).toHaveBeenLastCalledWith(0)
      expect(mocks.spawn).toHaveBeenCalledOnce()
    }
  )

  it('keeps the original acceleration, 5ms debounce and direction reversal', async () => {
    await service.handleVolume(1002)
    await vi.advanceTimersByTimeAsync(2)
    await service.handleVolume(1002)
    await vi.advanceTimersByTimeAsync(4)
    expect(mocks.spawn).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(bridge.requests[0]).toMatchObject({ command: 'volume_up', repetitions: 4 })
    bridge.respond(48)
    await vi.advanceTimersByTimeAsync(0)
    await service.handleVolume(998)
    await vi.advanceTimersByTimeAsync(5)
    expect(bridge.requests[1]).toMatchObject({ command: 'volume_down', repetitions: 1 })
    bridge.respond(46)
    await vi.advanceTimersByTimeAsync(0)
  })

  it.each([
    { elapsed: 75, repetitions: 3 },
    { elapsed: 76, repetitions: 2 },
    { elapsed: 120, repetitions: 2 },
    { elapsed: 121, repetitions: 1 }
  ])('preserves acceleration after $elapsed ms', async ({ elapsed, repetitions }) => {
    await service.handleVolume(1002)
    await vi.advanceTimersByTimeAsync(5)
    bridge.respond(42)
    await vi.advanceTimersByTimeAsync(elapsed - 5)
    await service.handleVolume(1002)
    await vi.advanceTimersByTimeAsync(5)
    expect(bridge.requests[1]).toMatchObject({ command: 'volume_up', repetitions })
    bridge.respond(44)
    await vi.advanceTimersByTimeAsync(0)
  })

  it('serializes bridge requests and cancels a pending turn when mute is pressed', async () => {
    await service.handleVolume(1002)
    await vi.advanceTimersByTimeAsync(5)
    await service.handleVolume(998)
    await vi.advanceTimersByTimeAsync(5)
    expect(bridge.requests).toHaveLength(1)
    bridge.respond(42)
    await vi.advanceTimersByTimeAsync(0)
    expect(bridge.requests[1]).toMatchObject({ command: 'volume_down' })
    bridge.respond(40)
    await vi.advanceTimersByTimeAsync(0)
    await service.handleVolume(1002)
    await service.handleVolume(-1)
    await vi.advanceTimersByTimeAsync(5)
    expect(bridge.requests[2]).toMatchObject({ command: 'volume_mute' })
    expect(bridge.requests).toHaveLength(3)
    bridge.respond(40)
    await vi.advanceTimersByTimeAsync(0)
  })

  it.each([0, 51, 100])(
    'sets absolute %s through installed loudness and unmutes as before',
    async (volume) => {
      loudnessOutput = '40 1'
      await service.handleVolume(volume)
      await vi.advanceTimersByTimeAsync(5)
      expect(mocks.execFile.mock.calls.map((call) => call[1])).toEqual([
        [],
        ['unmute'],
        [String(volume)]
      ])
      expect(
        mocks.execFile.mock.calls.every(
          (call) =>
            call[0] === join(serverDirectory, 'adjust_get_current_system_volume_vista_plus.exe')
        )
      ).toBe(true)
      expect(publish).toHaveBeenLastCalledWith(volume)
      expect(mocks.spawn).not.toHaveBeenCalled()
    }
  )

  it('debounces and clamps absolute volume without an extra unmute when already unmuted', async () => {
    await service.handleVolume(20)
    await service.handleVolume(22.7)
    await vi.advanceTimersByTimeAsync(5)
    expect(mocks.execFile.mock.calls.map((call) => call[1])).toEqual([[], ['23']])
    await service.handleVolume(101)
    await vi.advanceTimersByTimeAsync(5)
    expect(publish).toHaveBeenLastCalledWith(100)
    await service.handleVolume(-2)
    await vi.advanceTimersByTimeAsync(5)
    expect(publish).toHaveBeenLastCalledWith(0)
  })

  it.each([Number.NaN, Infinity, -Infinity, 1000])(
    'ignores invalid or zero-delta input %s',
    async (payload) => {
      await service.handleVolume(payload)
      await vi.advanceTimersByTimeAsync(20)
      expect(mocks.spawn).not.toHaveBeenCalled()
      expect(mocks.execFile).not.toHaveBeenCalled()
    }
  )

  it('allows a cold bridge longer than 1.5s and never replays a timed out command', async () => {
    service.initialize()
    await service.handleVolume(1002)
    await vi.advanceTimersByTimeAsync(2000)
    expect(mocks.execFile).not.toHaveBeenCalled()
    expect(publish).not.toHaveBeenCalled()
    bridge.respond(42)
    await vi.advanceTimersByTimeAsync(0)
    expect(publish).toHaveBeenCalledWith(42)
    await service.handleVolume(1002)
    await vi.advanceTimersByTimeAsync(1600)
    expect(bridge.requests).toHaveLength(2)
    expect(mocks.spawn).toHaveBeenCalledOnce()
    expect(mocks.execFile.mock.calls.every((call) => call[1].length === 0)).toBe(true)
  })

  it.each([null, undefined])(
    'does not invent zero for an unavailable bridge volume %s',
    async (volume) => {
      await service.handleVolume(1002)
      await vi.advanceTimersByTimeAsync(5)
      bridge.respond(volume)
      await vi.advanceTimersByTimeAsync(0)
      expect(publish).not.toHaveBeenCalled()
    }
  )

  it('handles bridge and loudness failure without replaying or rejecting the queue', async () => {
    mocks.execFile.mockImplementation((_file, _args, _options, callback) => {
      const child = new FakeChild()
      queueMicrotask(() => {
        child.exitCode = 1
        callback(new Error('unavailable'), '', '')
        child.emit('exit', 1)
      })
      return child
    })
    await service.handleVolume(1002)
    await vi.advanceTimersByTimeAsync(5)
    bridge.respond(undefined, false)
    await vi.advanceTimersByTimeAsync(55)
    expect(bridge.requests).toHaveLength(1)
    expect(publish).not.toHaveBeenCalled()
    await service.handleVolume(50)
    await vi.advanceTimersByTimeAsync(5)
    expect(publish).not.toHaveBeenCalled()
    await service.handleVolume(-1)
    await vi.advanceTimersByTimeAsync(0)
    bridge.respond(40)
    await vi.advanceTimersByTimeAsync(0)
    expect(publish).toHaveBeenLastCalledWith(40)
  })

  it('cancels deferred work on stop and waits for the bridge to exit before reuse', async () => {
    await service.handleVolume(1002)
    await vi.advanceTimersByTimeAsync(5)
    await service.handleVolume(998)
    await vi.advanceTimersByTimeAsync(5)
    await service.handleVolume(50)
    const stopped = service.stop()
    await vi.advanceTimersByTimeAsync(0)
    await stopped
    bridge.respond(90)
    await vi.advanceTimersByTimeAsync(100)
    expect(bridge.kill).toHaveBeenCalledOnce()
    expect(bridge.requests).toHaveLength(1)
    expect(mocks.execFile).not.toHaveBeenCalled()
    expect(publish).not.toHaveBeenCalled()
    bridge = new FakeChild()
    mocks.spawn.mockReturnValue(bridge)
    await service.handleVolume(998)
    await vi.advanceTimersByTimeAsync(5)
    expect(bridge.requests[0]).toMatchObject({ command: 'volume_down', repetitions: 1 })
    bridge.respond(38)
    await vi.advanceTimersByTimeAsync(0)
    expect(publish).toHaveBeenLastCalledWith(38)
  })

  it('recovers after a bridge process error without starting any media worker', async () => {
    await service.handleVolume(-1)
    await vi.advanceTimersByTimeAsync(0)
    bridge.emit('error', new Error('spawn failed'))
    await vi.advanceTimersByTimeAsync(60)
    bridge = new FakeChild()
    mocks.spawn.mockReturnValue(bridge)
    await service.handleVolume(998)
    await vi.advanceTimersByTimeAsync(5)
    bridge.respond(38)
    await vi.advanceTimersByTimeAsync(0)
    expect(
      mocks.spawn.mock.calls.every(
        (call) =>
          call[0] === 'powershell.exe' &&
          call[1].at(-1) === join(serverDirectory, 'windowsVolumeBridge.ps1')
      )
    ).toBe(true)
    expect(publish).toHaveBeenLastCalledWith(38)
  })

  it('kills an in-flight absolute-volume helper and prevents subsequent unmute/set commands', async () => {
    const helper = new FakeChild()
    let finish: (error: Error | null, stdout: string, stderr: string) => void
    mocks.execFile.mockImplementation((_file, _args, _options, callback) => {
      finish = callback
      return helper
    })
    helper.once('exit', () => finish(new Error('terminated'), '', ''))
    await service.handleVolume(80)
    await vi.advanceTimersByTimeAsync(5)
    expect(mocks.execFile).toHaveBeenCalledOnce()
    const stopped = service.stop()
    await vi.advanceTimersByTimeAsync(0)
    await stopped
    expect(helper.kill).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(100)
    expect(mocks.execFile.mock.calls.map((call) => call[1])).toEqual([[]])
    expect(publish).not.toHaveBeenCalled()
  })

  it('stops the small bridge on application shutdown, with one registered listener', async () => {
    service.initialize()
    service.initialize()
    expect(mocks.once).toHaveBeenCalledOnce()
    expect(mocks.once.mock.calls[0][0]).toBe('before-quit')
    mocks.once.mock.calls[0][1]()
    await vi.advanceTimersByTimeAsync(0)
    expect(bridge.kill).toHaveBeenCalledOnce()
    expect(bridge.requests).toHaveLength(0)
  })

  it('reports refused termination and blocks commands until a retry really stops the child', async () => {
    service.initialize()
    bridge.kill.mockReturnValueOnce(false)
    await expect(service.stop()).rejects.toThrow('rejected termination')
    await service.handleVolume(1002)
    await vi.advanceTimersByTimeAsync(10)
    expect(bridge.requests).toHaveLength(0)
    expect(mocks.spawn).toHaveBeenCalledOnce()
    const retry = service.stop()
    await vi.advanceTimersByTimeAsync(0)
    await retry
    expect(bridge.kill).toHaveBeenCalledTimes(2)
  })

  it('reports a child that never exits instead of waiting forever or claiming it stopped', async () => {
    service.initialize()
    bridge.kill.mockReturnValueOnce(true)
    const stopped = expect(service.stop()).rejects.toThrow('did not exit')
    await vi.advanceTimersByTimeAsync(2000)
    await stopped
    await service.handleVolume(-1)
    await vi.advanceTimersByTimeAsync(10)
    expect(bridge.requests).toHaveLength(0)
    const retry = service.stop()
    await vi.advanceTimersByTimeAsync(0)
    await retry
  })
})
