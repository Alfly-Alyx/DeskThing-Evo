import { describe, it, expect, vi, beforeEach } from 'vitest'

const register = vi.fn(async () => ({ success: true }))

vi.mock('@server/services/stats/statsFetchWrapper', () => ({
  DeskThingStats: Object.assign(
    vi.fn(() => ({ register, send: vi.fn(async () => ({ success: true })) })),
    { readPrivateKey: vi.fn(async () => 'key') }
  )
}))
vi.mock('@server/utils/machineId', () => ({
  getMachineId: vi.fn(async () => ({ clientId: 'id', privateKey: 'k', publicKey: 'p' }))
}))
vi.mock('@server/utils/logger', () => ({
  default: { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() }
}))

import { StatsStore } from '@server/stores/statsStore'

function settings(collect: boolean) {
  const listeners: Record<string, (value: unknown) => unknown> = {}
  return {
    store: {
      getSetting: vi.fn(async () => collect),
      on: vi.fn((key: string, listener: (value: unknown) => unknown) => {
        listeners[key] = listener
      })
    },
    change: (value: boolean) => listeners.flag_collectStats(value)
  }
}

describe('StatsStore registration', () => {
  beforeEach(() => {
    register.mockClear()
    vi.useFakeTimers()
  })

  it('sends nothing at start while stats are turned off', async () => {
    const { store } = settings(false)
    const stats = new StatsStore(store as never)
    await stats.initialize()
    expect(register).not.toHaveBeenCalled()
    stats.dispose()
  })

  it('registers once the user opts in, and at start when already opted in', async () => {
    const off = settings(false)
    const stats = new StatsStore(off.store as never)
    await stats.initialize()
    await off.change(true)
    expect(register).toHaveBeenCalledTimes(1)
    stats.dispose()

    register.mockClear()
    const on = settings(true)
    const optedIn = new StatsStore(on.store as never)
    await optedIn.initialize()
    expect(register).toHaveBeenCalledTimes(1)
    optedIn.dispose()
  })
})

describe('default settings', () => {
  it('keep stats off until the user turns them on', async () => {
    vi.doMock('electron', () => ({ app: { getVersion: () => '0.0.0', getPath: () => '' } }))
    vi.doMock('@server/utils/address', () => ({ getLocalIpAddresses: () => [] }))
    const { defaultSettings } = await import('@server/static/defaultSettings')
    expect(defaultSettings.flag_collectStats).toBe(false)
  })
})
