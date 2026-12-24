/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { AppProcessStore } from '../../../src/main/stores/appProcessStore'
import { App } from '@deskthing/types'
import Logger from '@server/utils/logger'
import { stat } from 'node:fs/promises'
import { AppProcessTypes } from '@shared/stores/appProcessStore'
import { Worker } from 'node:worker_threads'

vi.mock('node:worker_threads', () => ({
  Worker: vi.fn().mockImplementation(() => ({
    on: vi.fn(),
    postMessage: vi.fn(),
    stdout: { on: vi.fn() },
    stderr: { on: vi.fn() },
    terminate: vi.fn()
  })),
  parentPort: vi.fn()
}))

vi.mock('electron', () => ({
  app: {
    getPath: vi.fn().mockReturnValue('/mock/path')
  }
}))

vi.mock('@server/utils/logger', () => ({
  default: {
    info: vi.fn(),
    error: vi.fn(),
    warn: vi.fn(),
    debug: vi.fn(),
    log: vi.fn()
  }
}))

vi.mock('node:fs/promises', () => ({
  stat: vi.fn(),
  readFile: vi.fn(),
  writeFile: vi.fn()
}))

describe('AppProcessStore', () => {
  let appProcessStore: AppProcessStore

  beforeEach(() => {
    vi.clearAllMocks()
    appProcessStore = new AppProcessStore()

    vi.spyOn(appProcessStore, 'emit').mockReturnValue(true)
  })

  describe('Process Management', () => {
    it('waits for actual worker termination before declaring the source released', async () => {
      vi.mocked(stat).mockResolvedValue({} as any)
      await appProcessStore.spawnProcess({ name: 'audio' } as App)
      const worker = vi.mocked(Worker).mock.results.at(-1)?.value
      let finish!: (code: number) => void
      worker.terminate.mockImplementation(
        () =>
          new Promise<number>((resolve) => {
            finish = resolve
          })
      )
      let completed = false
      const stopping = appProcessStore.terminateProcess('audio').then((result) => {
        completed = true
        return result
      })
      await Promise.resolve()
      expect(completed).toBe(false)
      expect(appProcessStore.getActiveProcessIds()).toContain('audio')
      finish(0)
      await expect(stopping).resolves.toBe(true)
      expect(appProcessStore.getActiveProcessIds()).not.toContain('audio')
    })

    it('keeps tracking a worker when its termination fails', async () => {
      vi.mocked(stat).mockResolvedValue({} as any)
      await appProcessStore.spawnProcess({ name: 'audio' } as App)
      const worker = vi.mocked(Worker).mock.results.at(-1)?.value
      worker.terminate.mockRejectedValue(new Error('Termination failed'))
      await expect(appProcessStore.terminateProcess('audio')).resolves.toBe(false)
      expect(appProcessStore.getActiveProcessIds()).toContain('audio')
    })

    it('should fail to spawn process when entry point not found', async () => {
      vi.mocked(stat).mockRejectedValue(new Error('File not found'))

      const result = await appProcessStore.spawnProcess({ name: 'nonexistentApp' } as App)

      expect(appProcessStore.emit).toHaveBeenCalledWith(AppProcessTypes.ERROR, 'nonexistentApp')
      expect(result).toBe(false)
      expect(Logger.error).toHaveBeenCalled()
    })
    it('should handle postMessage errors', async () => {
      await appProcessStore.postMessage('nonexistentApp', { type: 'start' })
      expect(Logger.warn).toHaveBeenCalled()
    })

    it('should prevent spawning duplicate processes', async () => {
      vi.mocked(stat).mockResolvedValue({} as any)

      await appProcessStore.spawnProcess({ name: 'testApp' } as App)
      const result = await appProcessStore.spawnProcess({ name: 'testApp' } as App)

      expect(result).toBe(false)
      expect(Logger.warn).toHaveBeenCalled()
    })

    it('ignores the late exit of a worker that was already replaced', async () => {
      vi.mocked(stat).mockResolvedValue({} as any)
      await appProcessStore.spawnProcess({ name: 'audio' } as App)
      const oldWorker = vi.mocked(Worker).mock.results.at(-1)?.value
      const oldExit = oldWorker.on.mock.calls.find(([event]) => event === 'exit')[1]
      oldWorker.terminate.mockResolvedValue(0)
      await appProcessStore.terminateProcess('audio')
      await appProcessStore.spawnProcess({ name: 'audio' } as App)
      vi.mocked(appProcessStore.emit).mockClear()

      oldExit(1)

      expect(appProcessStore.getActiveProcessIds()).toContain('audio')
      expect(appProcessStore.emit).not.toHaveBeenCalledWith(AppProcessTypes.STOPPED, 'audio')
    })
  })
})
