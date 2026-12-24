// Run from the repository root: node --test DeskThingClient/test/music-store.test.mjs
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { test } from 'node:test'

const clientRequire = createRequire(new URL('../package.json', import.meta.url))
const serverRequire = createRequire(new URL('../../DeskThingServer/package.json', import.meta.url))
const { transformSync } = serverRequire('esbuild')
const { ClientPlatformIDs } = clientRequire('@deskthing/types')

function loadMusicStore() {
  const source = readFileSync(new URL('../src/stores/musicStore.ts', import.meta.url), 'utf8')
  const { code } = transformSync(source, {
    loader: 'ts', format: 'cjs', target: 'node18'
  })
  const websocketStore = { getState: () => ({ send: () => {} }) }
  const module = { exports: {} }
  const scopedRequire = (id) => {
    if (id === 'zustand') return clientRequire(id)
    if (id === '@deskthing/types') return clientRequire(id)
    if (id === './websocketStore') return { __esModule: true, default: websocketStore }
    if (id === './mappingStore') {
      return { useMappingStore: { getState: () => ({ updateIcon: () => {} }) } }
    }
    if (id === './settingsStore') {
      return {
        useSettingsStore: {
          getState: () => ({
            manifest: {
              context: {
                id: ClientPlatformIDs.CarThing,
                ip: 'localhost',
                port: 8891
              }
            }
          })
        }
      }
    }
    if (id === '@src/utils/Logger') {
      return { __esModule: true, default: { info: () => {} } }
    }
    if (id === '@src/utils/mediaTitle') {
      return { getDisplayableMediaText: (value) => value }
    }
    throw new Error(`Unexpected fixture dependency: ${id}`)
  }
  new Function('require', 'module', 'exports', code)(scopedRequire, module, module.exports)
  return module.exports.useMusicStore
}

test('progress updates continue when the thumbnail already uses the DeskThing address', () => {
  const useMusicStore = loadMusicStore()
  const thumbnail = 'http://localhost:8891/proxy/v1?url=https%3A%2F%2Fi.ytimg.com%2Fcover.jpg'
  const first = {
    id: 'youtube:video-123',
    track_name: 'Video',
    track_duration: 240000,
    track_progress: 31000,
    thumbnail,
    is_playing: true
  }

  useMusicStore.getState().setSong(first)
  useMusicStore.getState().setSong({ ...first, track_progress: 37000 })

  assert.equal(useMusicStore.getState().song.track_progress, 37000)
  assert.equal(useMusicStore.getState().song.thumbnail, thumbnail)
})

test('a stale browser sample cannot undo a manual seek', () => {
  const originalNow = Date.now
  let now = 1000
  Date.now = () => now

  try {
    const useMusicStore = loadMusicStore()
    const song = {
      id: 'youtube:seek-test',
      track_name: 'Long video',
      track_duration: 900000,
      track_progress: 100000,
      is_playing: true
    }

    useMusicStore.getState().setSong(song)
    useMusicStore.getState().seek(500000)

    now = 4500
    useMusicStore.getState().setSong({ ...song, track_progress: 103000 })
    assert.equal(useMusicStore.getState().song.track_progress, 503500)

    now = 12000
    useMusicStore.getState().setSong({ ...song, track_progress: 511000 })
    assert.equal(useMusicStore.getState().song.track_progress, 511000)
  } finally {
    Date.now = originalNow
  }
})

test('rewind and fast forward move the bar 15 s within the track', () => {
  const useMusicStore = loadMusicStore()
  const song = { id: 'file:a', track_name: 'A', track_duration: 200000, track_progress: 60000, is_playing: true }
  useMusicStore.getState().setSong(song)
  useMusicStore.getState().rewind()
  assert.equal(useMusicStore.getState().song.track_progress, 45000)
  useMusicStore.getState().setSong({ ...song, track_progress: 5000 })
  useMusicStore.getState().rewind()
  assert.equal(useMusicStore.getState().song.track_progress, 0)
  useMusicStore.getState().setSong({ ...song, track_progress: 195000 })
  useMusicStore.getState().fastForward()
  assert.equal(useMusicStore.getState().song.track_progress, 200000)
})

test('a late sample of the old track after Next does not pull the bar back', () => {
  const originalNow = Date.now
  let now = 1000
  Date.now = () => now
  try {
    const useMusicStore = loadMusicStore()
    const old = { id: 'file:old', track_name: 'Old', track_duration: 300000, track_progress: 120000, is_playing: true }
    useMusicStore.getState().setSong(old)
    useMusicStore.getState().next()
    assert.equal(useMusicStore.getState().song.track_progress, 0)

    now = 1800
    useMusicStore.getState().setSong({ ...old, track_progress: 121000 })
    assert.equal(useMusicStore.getState().song.track_progress, 800)

    now = 2500
    const fresh = { id: 'file:new', track_name: 'New', track_duration: 200000, track_progress: 1500, is_playing: true }
    useMusicStore.getState().setSong(fresh)
    assert.equal(useMusicStore.getState().song.track_progress, 1500)
    assert.equal(useMusicStore.getState().song.track_name, 'New')
  } finally {
    Date.now = originalNow
  }
})

test('Previous that restarts the same track is accepted at once', () => {
  const originalNow = Date.now
  let now = 1000
  Date.now = () => now
  try {
    const useMusicStore = loadMusicStore()
    const song = { id: 'file:a', track_name: 'A', track_duration: 300000, track_progress: 90000, is_playing: true }
    useMusicStore.getState().setSong(song)
    useMusicStore.getState().previous()
    now = 1500
    useMusicStore.getState().setSong({ ...song, track_progress: 400 })
    now = 20000
    useMusicStore.getState().setSong({ ...song, track_progress: 19400 })
    assert.equal(useMusicStore.getState().song.track_progress, 19400)
  } finally {
    Date.now = originalNow
  }
})
