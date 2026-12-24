import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MediaStore } from '../../../../DeskThingApps/audio/server/mediaStore'
import { WindowsVolumeBridge } from '../../../../DeskThingApps/audio/server/windowsVolumeBridge'

// These tests exercise the actual routing and response parsing without starting
// a player, a PowerShell process, or changing the machine's audio output.
vi.mock('node:child_process', () => ({
  spawn: vi.fn(() => {
    throw new Error('Audio unit tests must not launch a process')
  })
}))
vi.mock('../../../../DeskThingApps/audio/server/nowplayingWrapper', () => ({
  NowPlaying: vi.fn()
}))
vi.mock('../../../../DeskThingApps/audio/server/mpcWeb', () => ({
  MpcWebClient: vi.fn(() => ({ getStatus: async () => null }))
}))
vi.mock('../../../../DeskThingApps/audio/server/imageUtils', () => ({
  saveImage: vi.fn(), saveLocalArtwork: vi.fn(), clearLocalArtworkCache: vi.fn()
}))
vi.mock('../../../../DeskThingApps/audio/node_modules/@deskthing/server/dist/index.js', () => ({
  DeskThing: { sendSong: vi.fn() }
}))
vi.mock('../../../../DeskThingApps/audio/node_modules/@deskthing/types/dist/index.js', () => ({
  SongAbilities: {}
}))
vi.mock('../../../../DeskThingApps/audio/node_modules/loudness/index.js', () => ({
  default: {}
}))

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('native Windows volume response', () => {
  it.each([null, undefined])('does not turn unavailable volume %s into zero', async (volume) => {
    const bridge = new WindowsVolumeBridge()
    const request = vi
      .spyOn(
        bridge as unknown as {
          request: () => Promise<{ ok: boolean; volume?: number | null }>
        },
        'request'
      )
      .mockResolvedValue({ ok: true, volume })

    expect(await bridge.volume('up')).toEqual({ ok: true, volume: undefined })
    expect(request).toHaveBeenCalledWith({ command: 'volume_up', repetitions: 1 })
  })

  it.each([0, 42, 100])('preserves the actual reported volume %s', async (volume) => {
    const bridge = new WindowsVolumeBridge()
    vi.spyOn(
      bridge as unknown as {
        request: () => Promise<{ ok: boolean; volume: number }>
      },
      'request'
    ).mockResolvedValue({ ok: true, volume })

    expect(await bridge.volume('down')).toEqual({ ok: true, volume })
  })
})

describe('Windows volume fallback direction', () => {
  type VolumeStore = {
    adjustVolume: (delta: number) => Promise<void>
    volumeMedia: { volume: ReturnType<typeof vi.fn> }
    sendWindowsAppCommand: ReturnType<typeof vi.fn>
    syncVolumeNow: ReturnType<typeof vi.fn>
    scheduleVolumeSync: ReturnType<typeof vi.fn>
    publishVolume: ReturnType<typeof vi.fn>
  }
  let store: VolumeStore

  beforeEach(() => {
    vi.stubGlobal('process', { ...process, platform: 'win32' })
    store = Object.assign(Object.create(MediaStore.prototype), {
      volumeMedia: { volume: vi.fn().mockResolvedValue({ ok: false }) },
      sendWindowsAppCommand: vi.fn().mockResolvedValue(undefined),
      syncVolumeNow: vi.fn().mockResolvedValue(undefined),
      scheduleVolumeSync: vi.fn(),
      publishVolume: vi.fn()
    }) as VolumeStore
  })

  // WM_APPCOMMAND uses VOLUME_UP=10 and VOLUME_DOWN=9. These numbers
  // differ from the private command identifiers inside the PowerShell bridge.
  it.each([
    { delta: 2, direction: 'up', appCommand: 10, steps: 1 },
    { delta: -2, direction: 'down', appCommand: 9, steps: 1 },
    { delta: 6, direction: 'up', appCommand: 10, steps: 3 },
    { delta: -6, direction: 'down', appCommand: 9, steps: 3 }
  ])(
    'keeps direction and step count for delta $delta after bridge failure',
    async ({ delta, direction, appCommand, steps }) => {
      await store.adjustVolume(delta)

      expect(store.volumeMedia.volume).toHaveBeenCalledWith(direction, steps)
      expect(store.sendWindowsAppCommand).toHaveBeenCalledExactlyOnceWith(appCommand, steps)
      expect(store.syncVolumeNow).toHaveBeenCalledOnce()
      expect(store.scheduleVolumeSync).toHaveBeenCalledOnce()
    }
  )

  it('does not send a second command when the native bridge succeeds', async () => {
    store.volumeMedia.volume.mockResolvedValue({ ok: true, volume: 44 })

    await store.adjustVolume(2)

    expect(store.sendWindowsAppCommand).not.toHaveBeenCalled()
    expect(store.publishVolume).toHaveBeenCalledWith(44)
    expect(store.scheduleVolumeSync).toHaveBeenCalledOnce()
  })
})
