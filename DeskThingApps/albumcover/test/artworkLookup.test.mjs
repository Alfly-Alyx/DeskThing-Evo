import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createArtworkLookup, getArtworkLookupParams, getArtworkSourceKey } from '../src/albumCover.js'

function fixture() {
  let now = 0
  let sequence = 0
  let requests = 0
  const timers = new Map()
  const results = []
  const sentTokens = []
  const key = 'Artist\nAlbum'
  const lookup = createArtworkLookup({
    key,
    request: token => { requests++; sentTokens.push(token) },
    onResult: url => results.push(url),
    setTimer: (callback, delay) => {
      const id = ++sequence
      timers.set(id, { at: now + delay, callback })
      return id
    },
    clearTimer: id => timers.delete(id)
  })
  const advance = elapsed => {
    const end = now + elapsed
    let next
    while ((next = [...timers].sort((a, b) => a[1].at - b[1].at)[0]) && next[1].at <= end) {
      timers.delete(next[0])
      now = next[1].at
      next[1].callback()
    }
    now = end
  }
  return { lookup, key, results, advance, timers, sentTokens,
    receive: payload => lookup.receive({ requestId: lookup.requestId, ...payload }),
    get requests() { return requests } }
}

test('a temporarily missing cover is retried and a successful response stops polling', () => {
  const state = fixture()
  state.lookup.start()
  assert.equal(state.requests, 1)
  state.receive({ key: state.key, url: null })
  state.advance(1999)
  assert.equal(state.requests, 1)
  state.advance(1)
  assert.equal(state.requests, 2)
  state.receive({ key: state.key, url: '/cover.jpg' })
  state.advance(60000)
  assert.deepEqual(state.results, ['/cover.jpg'])
  assert.equal(state.requests, 2)
  assert.equal(state.timers.size, 0)
})

test('missing responses and stable missing covers stop after three attempts', () => {
  const silence = fixture()
  silence.lookup.start()
  silence.advance(60000)
  assert.equal(silence.requests, 3)
  assert.equal(silence.timers.size, 0)

  const missing = fixture()
  missing.lookup.start()
  for (let attempt = 0; attempt < 3; attempt++) {
    missing.receive({ key: missing.key, url: null })
    missing.advance(2000)
  }
  missing.advance(60000)
  assert.equal(missing.requests, 3)
  assert.equal(missing.timers.size, 0)
})

test('a returned URL that fails to load retries within the same three-attempt budget', () => {
  const state = fixture()
  state.lookup.start()
  for (let attempt = 0; attempt < 3; attempt++) {
    state.receive({ key: state.key, url: '/temporarily-unavailable.jpg' })
    state.lookup.imageFailed()
    state.advance(2000)
  }
  state.advance(60000)
  assert.equal(state.requests, 3)
  assert.equal(state.results.length, 3)
  assert.equal(state.timers.size, 0)
})

test('obsolete album responses and cancelled requests never replace the current cover', () => {
  const state = fixture()
  state.lookup.start()
  assert.equal(state.receive({ key: 'Old Artist\nOld Album', url: '/old.jpg' }), false)
  state.lookup.stop()
  assert.equal(state.receive({ key: state.key, url: '/late.jpg' }), false)
  state.advance(60000)
  assert.deepEqual(state.results, [])
  assert.equal(state.requests, 1)
  assert.equal(state.timers.size, 0)
})

test('a new lookup ignores a delayed result for the same album from previous settings or track', () => {
  const previous = fixture()
  previous.lookup.start()
  previous.lookup.stop()
  const current = fixture()
  current.lookup.start()
  assert.notEqual(current.lookup.requestId, previous.lookup.requestId)
  assert.equal(current.receive({
    key: current.key, requestId: previous.lookup.requestId, url: '/old-directory/cover.jpg'
  }), false)
  assert.deepEqual(current.results, [])
  current.receive({ key: current.key, url: null })
  current.advance(2000)
  assert.deepEqual(current.sentTokens, [current.lookup.requestId, current.lookup.requestId])
  current.receive({ key: current.key, url: '/new-directory/cover.jpg' })
  assert.deepEqual(current.results, ['/new-directory/cover.jpg'])
  assert.equal(current.timers.size, 0)
})

test('timestamp IDs from repeated music ticks keep the same lookup generation', () => {
  const song = { artist: 'Red Hot Chili Peppers', album: 'Live In Hyde Park Disc1',
    track_name: 'Intro', device_id: 'fallback:jriver:local', thumbnail: null }
  const initial = { ...song, id: '1000000' }
  const source = getArtworkSourceKey(initial)
  const state = fixture()
  state.lookup.start()
  const generation = state.lookup.requestId
  for (let time = 1000630; time < 1006300; time += 630) {
    const tick = { ...song, id: String(time), track_progress: time - 1000000 }
    assert.equal(getArtworkSourceKey(tick), source)
    assert.deepEqual(getArtworkLookupParams(tick), getArtworkLookupParams(initial))
    state.advance(630)
  }
  assert.equal(state.requests, 1)
  assert.equal(state.lookup.requestId, generation)
  assert.equal(getArtworkLookupParams(initial).id, undefined)
  assert.equal(getArtworkLookupParams(initial).device_id, 'fallback:jriver:local')
  assert.equal(getArtworkLookupParams({ ...song, id: 'jriver:355398' }).id, 'jriver:355398')
  assert.notEqual(getArtworkSourceKey({ ...initial, track_name: 'Next track' }), source)
  assert.notEqual(getArtworkSourceKey({ ...initial, device_id: 'other-player' }), source)
})
