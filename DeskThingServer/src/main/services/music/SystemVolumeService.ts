import { app } from 'electron'
import {
  spawn,
  execFile,
  type ChildProcess,
  type ChildProcessWithoutNullStreams
} from 'node:child_process'
import { join } from 'node:path'
import { createInterface, type Interface } from 'node:readline'

type VolumeResponse = { requestId?: number; ok: boolean; volume?: number | null }
type PendingRequest = {
  resolve: (response: VolumeResponse) => void
  timeout: NodeJS.Timeout
}

/** Computer volume only. Never imports or starts an audio provider or media collector. */
export class SystemVolumeService {
  private child: ChildProcessWithoutNullStreams | undefined
  private lines: Interface | undefined
  private requests = new Map<number, PendingRequest>()
  private requestId = 0
  private bridgeReady = false
  private generation = 0
  private volumeTimeout: NodeJS.Timeout | null = null
  private volumeSyncTimeout: NodeJS.Timeout | null = null
  private pendingVolume: number | null = null
  private pendingVolumeDelta = 0
  private volumeQueue: Promise<void> = Promise.resolve()
  private lastVolumeInputAt = 0
  private lastVolumeInputDirection = 0
  private cachedVolume: number | undefined
  private helpers = new Set<ChildProcess>()
  private stopping: Promise<void> | undefined
  private awaitingStop = false

  constructor(private onVolume?: (volume: number) => void) {
    app.once('before-quit', () => {
      void this.stop().catch((error) =>
        console.error('Unable to stop the system volume bridge.', error)
      )
    })
  }

  private get serverDirectory(): string {
    return join(app.getPath('userData'), 'apps', 'audio', 'server')
  }

  /** Loads only the existing small volume bridge; sends no volume command. */
  public initialize(): void {
    if (process.platform !== 'win32' || this.child || this.stopping || this.awaitingStop) return
    const child = spawn(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'RemoteSigned',
        '-File',
        join(this.serverDirectory, 'windowsVolumeBridge.ps1')
      ],
      { windowsHide: true }
    )
    this.child = child
    this.bridgeReady = false
    child.stderr.on('data', () => undefined)
    const lines = createInterface({ input: child.stdout })
    this.lines = lines
    lines.on('line', (line) => {
      if (this.child !== child) return
      try {
        const response = JSON.parse(line) as VolumeResponse
        if (response.requestId == null) return
        const pending = this.requests.get(response.requestId)
        if (!pending) return
        this.bridgeReady = true
        clearTimeout(pending.timeout)
        this.requests.delete(response.requestId)
        pending.resolve(response)
      } catch {
        // PowerShell can emit diagnostics before the JSON responses.
      }
    })
    const stopped = (): void => {
      lines.close()
      if (this.child !== child) return
      this.child = undefined
      this.lines = undefined
      this.resolvePending()
    }
    child.once('exit', stopped)
    child.once('error', stopped)
    child.stdin.on('error', stopped)
  }

  private resolvePending(): void {
    for (const pending of this.requests.values()) {
      clearTimeout(pending.timeout)
      pending.resolve({ ok: false })
    }
    this.requests.clear()
  }

  private request(command: 'up' | 'down' | 'mute', repetitions = 1): Promise<VolumeResponse> {
    const coldStart = !this.bridgeReady
    this.initialize()
    const child = this.child
    if (!child?.stdin.writable) return Promise.resolve({ ok: false })
    const requestId = ++this.requestId
    return new Promise((resolve) => {
      const timeout = setTimeout(
        () => {
          this.requests.delete(requestId)
          resolve({ ok: false })
        },
        coldStart ? 10000 : 1500
      )
      this.requests.set(requestId, { resolve, timeout })
      try {
        child.stdin.write(
          `${JSON.stringify({
            command: `volume_${command}`,
            repetitions: Math.min(20, Math.max(1, Math.trunc(repetitions))),
            requestId
          })}\n`
        )
      } catch {
        clearTimeout(timeout)
        this.requests.delete(requestId)
        resolve({ ok: false })
      }
    })
  }

  // Audio's installed loudness module is bundled into its worker entry point.
  // Reuse its existing executable and exact Windows adapter protocol instead
  // of importing that entry point (which would start the media provider).
  private runLoudness(generation: number, ...args: string[]): Promise<string> {
    if (generation !== this.generation) return Promise.reject(new Error('Volume service stopped'))
    return new Promise((resolve, reject) => {
      const child = execFile(
        join(this.serverDirectory, 'adjust_get_current_system_volume_vista_plus.exe'),
        args,
        { windowsHide: true, timeout: 1500 },
        (error, stdout) => {
          this.helpers.delete(child)
          if (error) reject(error)
          else if (generation !== this.generation) reject(new Error('Volume service stopped'))
          else resolve(stdout)
        }
      )
      this.helpers.add(child)
    })
  }

  private async volumeInfo(generation: number): Promise<{ volume: number; muted: boolean }> {
    const parts = (await this.runLoudness(generation)).split(' ')
    return { volume: parseInt(parts[0], 10), muted: Boolean(parseInt(parts[1], 10)) }
  }

  private publishVolume(volume: number | null | undefined, generation: number): void {
    if (generation !== this.generation || volume == null || !Number.isFinite(volume)) return
    this.cachedVolume = Math.min(100, Math.max(0, Math.round(volume)))
    this.onVolume?.(this.cachedVolume)
  }

  private async syncVolumeNow(generation: number): Promise<void> {
    try {
      this.publishVolume((await this.volumeInfo(generation)).volume, generation)
    } catch {
      // A later command can reconcile a temporarily unavailable volume probe.
    }
  }

  private scheduleVolumeSync(generation: number): void {
    if (generation !== this.generation) return
    if (this.volumeSyncTimeout) clearTimeout(this.volumeSyncTimeout)
    this.volumeSyncTimeout = setTimeout(() => {
      this.volumeSyncTimeout = null
      void this.syncVolumeNow(generation)
    }, 50)
  }

  private async setVolume(volume: number, generation: number): Promise<void> {
    if ((await this.volumeInfo(generation)).muted) await this.runLoudness(generation, 'unmute')
    await this.runLoudness(generation, String(volume))
    this.publishVolume(volume, generation)
  }

  private async nativeVolume(
    command: 'up' | 'down' | 'mute',
    repetitions: number,
    generation: number
  ): Promise<void> {
    const result = await this.request(command, repetitions)
    if (generation !== this.generation) return
    if (result.ok) this.publishVolume(result.volume, generation)
    // Never replay a command after a timeout/error: Windows may already have
    // applied it. The unchanged bridge itself supplies the Windows flyout.
    else await this.syncVolumeNow(generation)
    this.scheduleVolumeSync(generation)
  }

  private enqueueVolumeTask(task: (generation: number) => Promise<void>): void {
    const generation = this.generation
    const run = async (): Promise<void> => {
      if (generation !== this.generation) return
      try {
        await task(generation)
      } catch {
        // Do not leave the queue rejected or replay a failed volume command.
      }
    }
    this.volumeQueue = this.volumeQueue.then(run, run)
  }

  /** Accepts the original payload; debounced results are delivered by onVolume. */
  public async handleVolume(payload: number): Promise<number | undefined> {
    if (!Number.isFinite(payload) || process.platform !== 'win32') return undefined
    if (this.stopping) await this.stopping
    if (this.awaitingStop) return undefined
    if (payload === -1) {
      if (this.volumeTimeout) clearTimeout(this.volumeTimeout)
      this.volumeTimeout = null
      this.pendingVolume = null
      this.pendingVolumeDelta = 0
      this.enqueueVolumeTask((generation) => this.nativeVolume('mute', 1, generation))
      return this.cachedVolume
    }

    if (payload >= 990 && payload <= 1010) {
      const delta = Math.round(payload - 1000)
      if (delta === 0) return this.cachedVolume
      const now = Date.now()
      const direction = Math.sign(delta)
      const elapsed = now - this.lastVolumeInputAt
      const sameDirection = direction === this.lastVolumeInputDirection
      this.lastVolumeInputAt = now
      this.lastVolumeInputDirection = direction
      const acceleration =
        sameDirection && elapsed <= 75 ? 3 : sameDirection && elapsed <= 120 ? 2 : 1
      this.pendingVolume = null
      this.pendingVolumeDelta += delta * acceleration
      if (this.volumeTimeout) clearTimeout(this.volumeTimeout)
      this.volumeTimeout = setTimeout(() => {
        const pendingDelta = this.pendingVolumeDelta
        this.volumeTimeout = null
        this.pendingVolumeDelta = 0
        if (pendingDelta !== 0) {
          this.enqueueVolumeTask((generation) =>
            this.nativeVolume(
              pendingDelta > 0 ? 'up' : 'down',
              Math.max(1, Math.round(Math.abs(pendingDelta) / 2)),
              generation
            )
          )
        }
      }, 5)
      return this.cachedVolume
    }

    this.pendingVolume = Math.min(100, Math.max(0, Math.round(payload)))
    this.pendingVolumeDelta = 0
    if (this.volumeTimeout) clearTimeout(this.volumeTimeout)
    this.volumeTimeout = setTimeout(() => {
      const pendingVolume = this.pendingVolume
      this.volumeTimeout = null
      this.pendingVolume = null
      if (pendingVolume != null) {
        this.enqueueVolumeTask((generation) => this.setVolume(pendingVolume, generation))
      }
    }, 5)
    return this.cachedVolume
  }

  /** Cancels queued inputs and waits for the volume-only processes to exit. */
  public async stop(): Promise<void> {
    if (this.stopping) return this.stopping
    this.awaitingStop = true
    this.generation++
    if (this.volumeTimeout) clearTimeout(this.volumeTimeout)
    if (this.volumeSyncTimeout) clearTimeout(this.volumeSyncTimeout)
    this.volumeTimeout = null
    this.volumeSyncTimeout = null
    this.pendingVolume = null
    this.pendingVolumeDelta = 0
    this.lastVolumeInputAt = 0
    this.lastVolumeInputDirection = 0
    this.cachedVolume = undefined
    const children = [...this.helpers, ...(this.child ? [this.child] : [])]
    for (const child of children) this.helpers.add(child)
    this.child = undefined
    this.lines?.close()
    this.lines = undefined
    this.resolvePending()
    this.stopping = Promise.all(
      children.map(
        (child) =>
          new Promise<void>((resolve, reject) => {
            if (child.exitCode != null || child.signalCode != null) {
              this.helpers.delete(child)
              return resolve()
            }
            const cleanup = (): void => {
              clearTimeout(timeout)
              child.removeListener('exit', exited)
              child.removeListener('error', failed)
            }
            const exited = (): void => {
              cleanup()
              this.helpers.delete(child)
              resolve()
            }
            const failed = (error: Error): void => {
              cleanup()
              reject(error)
            }
            const timeout = setTimeout(
              () => failed(new Error('System volume process did not exit after termination')),
              2000
            )
            child.once('exit', exited)
            child.once('error', failed)
            try {
              if (!child.killed && !child.kill()) {
                failed(new Error('System volume process rejected termination'))
              }
            } catch (error) {
              failed(error instanceof Error ? error : new Error(String(error)))
            }
          })
      )
    ).then(() => undefined)
    try {
      await this.stopping
      await this.volumeQueue
      this.awaitingStop = false
    } finally {
      this.stopping = undefined
    }
  }
}
