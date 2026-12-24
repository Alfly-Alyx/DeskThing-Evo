import { describe, it, expect, vi } from 'vitest'

const { exec } = vi.hoisted(() => ({ exec: vi.fn() }))
vi.mock('child_process', () => ({ exec, default: { exec } }))
vi.mock('electron', () => ({ app: { getPath: () => '' } }))
vi.mock('@server/utils/logger', () => ({
  default: { log: vi.fn(), debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }
}))
vi.mock('@server/services/events/progressBus', () => ({
  progressBus: { start: vi.fn(), update: vi.fn(), complete: vi.fn(), error: vi.fn(), warn: vi.fn() }
}))

import { setupFirewall } from '@server/handlers/firewallHandler'

describe('setupFirewall', () => {
  it('refuses a port that is not a number before running any command', async () => {
    for (const port of ['8891; calc', '8891', 0, 70000, 1.5, NaN, null]) {
      await expect(setupFirewall(port as never)).rejects.toThrow('Invalid firewall port')
    }
    expect(exec).not.toHaveBeenCalled()
  })
})
