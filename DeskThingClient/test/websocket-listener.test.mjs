// Run from the repository root: node --test DeskThingClient/test/websocket-listener.test.mjs
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { test } from 'node:test'

const require = createRequire(new URL('../../DeskThingServer/package.json', import.meta.url))
const { transformSync } = require('esbuild')
const { DESKTHING_DEVICE } = require('@deskthing/types')

function loadListener({ onSong, onRefresh }) {
  const source = readFileSync(
    new URL('../src/components/websocketListener.tsx', import.meta.url),
    'utf8'
  )
  const { code } = transformSync(source, {
    loader: 'tsx', format: 'cjs', target: 'node18', jsx: 'automatic'
  })
  let messageHandler
  const websocketManager = {
    addListener: (handler) => { messageHandler = handler },
    removeListener: () => {}
  }
  const stores = {
    useMusicStore: (selector) => selector({ setSong: onSong, requestMusicData: onRefresh }),
    useWebSocketStore: { getState: () => websocketManager }
  }
  const module = { exports: {} }
  const scopedRequire = (id) => {
    if (id === '@src/stores') return { __esModule: true, ...stores }
    if (id === '@src/utils/serverWebsocketHandler') {
      return { __esModule: true, handleServerSocket: () => {} }
    }
    if (id === '@deskthing/types') return require(id)
    if (id === 'react') {
      return {
        __esModule: true,
        useEffect: (effect) => effect(),
        useState: (initial) => [initial, () => {}]
      }
    }
    throw new Error(`Unexpected fixture dependency: ${id}`)
  }
  new Function('require', 'module', 'exports', code)(scopedRequire, module, module.exports)
  module.exports.WebSocketListener()
  return (payload) => messageHandler({
    app: 'client',
    type: DESKTHING_DEVICE.MUSIC,
    payload
  })
}

test('rapid progress packets keep the historic per-packet refresh identity', () => {
  const received = []
  const dispatch = loadListener({ onSong: (song) => received.push(song), onRefresh: () => {} })
  const first = {
    id: 'youtube:video-123',
    track_name: 'Video',
    track_duration: 240000,
    track_progress: 31000,
    is_playing: true
  }
  const second = { ...first, track_progress: 37000 }

  const realNow = Date.now
  let now = 1000
  Date.now = () => ++now
  try {
    dispatch(first)
    dispatch(second)
  } finally {
    Date.now = realNow
  }

  assert.equal(received[0].track_progress, first.track_progress)
  assert.equal(received[1].track_progress, second.track_progress)
  assert.notEqual(received[0].id, received[1].id)
})
