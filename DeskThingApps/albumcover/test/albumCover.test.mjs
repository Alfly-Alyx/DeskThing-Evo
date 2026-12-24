import assert from 'node:assert/strict'
import { test } from 'node:test'
import { getImageFit, getArtworkUrl, getVisibleArtwork, getArtworkStyle, getDisplayableMediaText, getMediaText, getClockText, getArtworkLookupKey, getArtworkLookupParams } from '../src/albumCover.js'
import { subscribeToDeskThing } from '../src/subscribeToDeskThing.js'
import { artworkKey, comparableArtworkName, defaultArtworkAppData, findLocalArtwork, selectArtworkFilename } from '../server/artworkFallback.mjs'

test('centered crop is available immediately, including when settings never arrive', () => {
  for (const settings of [undefined, null, {}, { imageFit: { value: 'invalid' } }]) {
    assert.equal(getImageFit(settings), 'cover')
    assert.deepEqual(getArtworkStyle(settings), {
      width: '100%', height: '100%', objectFit: 'cover', objectPosition: '50% 50%'
    })
  }
})

test('whole-image option remains centered and does not crop', () => {
  assert.deepEqual(getArtworkStyle({ imageFit: { value: 'contain' } }), {
    width: '100%', height: '100%', objectFit: 'contain', objectPosition: '50% 50%'
  })
})

test('standard HTTP, proxied, relative and embedded album art URLs are retained', () => {
  for (const thumbnail of ['https://example.test/cover.jpg', 'http://localhost:8891/proxy/v1?url=x',
    '/resource/cover.png', './cover.png', '../cover.png', 'data:image/png;base64,AA==', 'blob:https://example.test/id']) {
    assert.equal(getArtworkUrl({ thumbnail }), thumbnail)
  }
})

test('absent, placeholder and unsupported URLs leave the neutral background', () => {
  for (const thumbnail of ['', '  ', 'Nothing', 'none', 'undefined', null, 42,
    'javascript:alert(1)', 'file:///private.png', 'data:text/html,test']) {
    assert.equal(getArtworkUrl({ thumbnail }), null)
  }
  assert.equal(getArtworkUrl(undefined), null)
})

test('failed image falls back without a broken-image icon; a new cover can load', () => {
  const old = 'https://example.test/old.png'
  const next = 'https://example.test/new.png'
  assert.equal(getVisibleArtwork({ thumbnail: old }, old), null)
  assert.equal(getVisibleArtwork({ thumbnail: next }, old), next)
  assert.equal(getVisibleArtwork({}, old), null)
  assert.equal(getVisibleArtwork({ thumbnail: old }, old, '/resource/fallback.jpg'), '/resource/fallback.jpg')
  assert.equal(getVisibleArtwork({}, null, '/resource/fallback.jpg'), '/resource/fallback.jpg')
})

test('local artwork matching is exact, accent-insensitive and refuses ambiguity', async () => {
  const input = { artist: 'The Cure', album: 'Greatest Hits CD 2' }
  assert.equal(artworkKey(input), 'The Cure\nGreatest Hits CD 2')
  assert.equal(getArtworkLookupKey(input), artworkKey(input))
  assert.equal(comparableArtworkName('Thé Cure - Greatest Hits CD 2.JPG'), 'the cure greatest hits cd 2 jpg')
  assert.equal(selectArtworkFilename(['Other.jpg', 'The Cure - Greatest Hits CD 2.jpg'], input),
    'The Cure - Greatest Hits CD 2.jpg')
  assert.equal(selectArtworkFilename(['The Cure - Greatest Hits CD 2.jpg', 'Greatest Hits CD 2.png'], input), null)
  const directory = 'C:\\covers'
  const found = await findLocalArtwork(input, {
    configuredDirectory: directory,
    readDirectory: async (path) => path === directory
      ? [{ name: 'The Cure - Greatest Hits CD 2.jpg', isFile: () => true }]
      : []
  })
  assert.equal(found, 'C:\\covers\\The Cure - Greatest Hits CD 2.jpg')
})

test('JRiver discovery survives DeskThing workers that omit APPDATA', () => {
  assert.match(defaultArtworkAppData('win32', {}), /[\\/]AppData[\\/]Roaming$/)
  assert.equal(defaultArtworkAppData('win32', { APPDATA: 'D:\\Roaming' }), 'D:\\Roaming')
  assert.equal(defaultArtworkAppData('linux', {}), '')
})

test('lookup payload and response keys agree for placeholder, invisible and long media names', () => {
  for (const song of [
    { artist: 'Unknown', album: 'Greatest Hits' },
    { artist: 'The\u200b Cure', album: 'Unknown' },
    { artist: 'The Cure', album: 'Long album '.repeat(60) }
  ]) {
    assert.equal(getArtworkLookupKey(song), artworkKey(getArtworkLookupParams(song)))
  }
})

test('a successful or failed fallback cannot reactivate a broken primary image', () => {
  const primary = 'https://example.test/broken.jpg'
  const fallback = '/resource/image/albumcover/fallback.jpg'
  const failed = new Set([primary])
  assert.equal(getVisibleArtwork({ thumbnail: primary }, failed, fallback), fallback)
  failed.add(fallback)
  assert.equal(getVisibleArtwork({ thumbnail: primary }, failed, fallback), null)
  failed.delete(fallback)
  assert.equal(getVisibleArtwork({ thumbnail: primary }, failed, fallback), fallback)
  assert.ok(failed.has(primary))
})

function fixture() {
  const listeners = new Map()
  const received = { music: [], settings: [] }
  let resolveMusic
  let resolveSettings
  const sdk = {
    on: (event, callback) => {
      listeners.set(event, callback)
      return () => listeners.delete(event)
    },
    getMusic: () => new Promise((resolve) => { resolveMusic = resolve }),
    getSettings: () => new Promise((resolve) => { resolveSettings = resolve })
  }
  const stop = subscribeToDeskThing(sdk, { MUSIC: 'music', SETTINGS: 'settings' }, {
    music: (data) => received.music.push(data),
    settings: (data) => received.settings.push(data)
  })
  return { listeners, received, stop,
    resolveMusic: (value) => resolveMusic(value), resolveSettings: (value) => resolveSettings(value) }
}
const flush = () => new Promise((resolve) => setImmediate(resolve))

test('a delayed initial response cannot replace a newer song or setting event', async () => {
  const state = fixture()
  await flush()
  state.listeners.get('music')({ payload: { thumbnail: 'new' } })
  state.listeners.get('settings')({ payload: { imageFit: { value: 'contain' } } })
  state.resolveMusic({ thumbnail: 'old' })
  state.resolveSettings({ imageFit: { value: 'cover' } })
  await flush()
  assert.deepEqual(state.received.music, [{ thumbnail: 'new' }])
  assert.deepEqual(state.received.settings, [{ imageFit: { value: 'contain' } }])
  state.stop()
})

test('unmount removes subscriptions and ignores pending initial responses', async () => {
  const state = fixture()
  await flush()
  state.stop()
  state.resolveMusic({ thumbnail: 'old' })
  state.resolveSettings({})
  await flush()
  assert.equal(state.listeners.size, 0)
  assert.deepEqual(state.received, { music: [], settings: [] })
})

test('metadata follows Vinyl album, title and artist fields without requiring artwork', () => {
  assert.deepEqual(getMediaText({ album: 'Regional At Best', track_name: 'House Of Gold (Bonus Track)', artist: 'Twenty One Pilots' }), {
    album: 'Regional At Best', title: 'House Of Gold (Bonus Track)', artist: 'Twenty One Pilots'
  })
  assert.deepEqual(getMediaText(undefined), { album: '', title: '', artist: '' })
})

test('Vinyl placeholders and repeated/invisible variants are omitted without hiding real names', () => {
  for (const value of [undefined, null, 42, '', ' Nothing ', 'No media', 'No\u200BthingNothing', 'UNKNOWN / No Album', 'Ｎｏｎｅ']) {
    assert.equal(getDisplayableMediaText(value), '')
  }
  assert.equal(getDisplayableMediaText('  Unknown\nPleasures  '), 'Unknown Pleasures')
  assert.equal(getDisplayableMediaText('The Nothing'), 'The Nothing')
  assert.equal(getDisplayableMediaText('Été \u200Bd’hiver'), 'Été d’hiver')
})

test('host clock formatting is retained and uninitialized time adds no placeholder', () => {
  assert.equal(getClockText('1:50 PM'), '1:50 PM')
  assert.equal(getClockText('13:50'), '13:50')
  for (const value of [undefined, null, {}, { utcTime: NaN, timezoneOffset: 0 }]) assert.equal(getClockText(value), '')
  assert.equal(getClockText({ utcTime: Date.UTC(2026, 8, 6, 11, 50), timezoneOffset: -120 }), '1:50 PM')
})
