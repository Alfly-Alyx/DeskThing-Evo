import { describe, expect, it, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  EVO_AUDIO_ARCHIVE,
  EVO_AUDIO_SHA256,
  EVO_CLIENT_ARCHIVE,
  EVO_CLIENT_SHA256,
  EVO_FLASH_DRIVER,
  EVO_FLASH_DRIVER_SHA256,
  EVO_VINYLPLAYER_ARCHIVE,
  EVO_VINYLPLAYER_SHA256
} from '@server/services/evo/evoPackages'

vi.mock('electron', () => ({ app: { isPackaged: false, getAppPath: vi.fn(() => process.cwd()) } }))

const root = process.cwd()
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const build = pkg.build
const used: Array<[string, string]> = [
  [EVO_FLASH_DRIVER, EVO_FLASH_DRIVER_SHA256],
  [EVO_CLIENT_ARCHIVE, EVO_CLIENT_SHA256],
  [EVO_AUDIO_ARCHIVE, EVO_AUDIO_SHA256],
  [EVO_VINYLPLAYER_ARCHIVE, EVO_VINYLPLAYER_SHA256]
]

describe('bundled EVO packages in the installer', () => {
  it('ships exactly the packages EVO reads', () => {
    const entry = build.extraResources.find((resource) => resource.from === 'resources/evo')
    expect(entry.to).toBe('evo-packages')
    expect([...entry.filter].sort()).toEqual(used.map(([name]) => name).sort())
  })

  it('does not ship the package folder a second time inside the app', () => {
    expect(build.files).toContain('!resources/evo/**')
  })

  it('keeps local logs out of the app and points updates at the Evo repository', () => {
    expect(build.files).toContain('!logs/**')
    expect(pkg.repository.url).toBe('https://github.com/Alfly-Alyx/DeskThing-Evo.git')
  })

  it('has every shipped package on disk with the expected checksum', () => {
    for (const [name, sha256] of used) {
      const path = join(root, 'resources', 'evo', name)
      expect(existsSync(path), name).toBe(true)
      expect(createHash('sha256').update(readFileSync(path)).digest('hex'), name).toBe(sha256)
    }
  })
})
