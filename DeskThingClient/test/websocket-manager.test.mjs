// Run from the repository root: node --test DeskThingClient/test/websocket-manager.test.mjs
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { test } from 'node:test'

const require = createRequire(new URL('../../DeskThingServer/package.json', import.meta.url))
const { transformSync } = require('esbuild')

class FakeSocket {
  static CONNECTING = 0
  static OPEN = 1
  static CLOSING = 2
  static CLOSED = 3
  static created = []
  constructor(url) {
    this.url = url
    this.readyState = FakeSocket.CONNECTING
    this.closed = false
    FakeSocket.created.push(this)
  }
  open() {
    this.readyState = FakeSocket.OPEN
    this.onopen?.()
  }
  fail() {
    this.onerror?.(new Error('refused'))
    this.readyState = FakeSocket.CLOSED
  }
  close() {
    this.closed = true
    this.readyState = FakeSocket.CLOSED
  }
  send() {}
}

function loadManager() {
  const source = readFileSync(new URL('../src/utils/websocketManager.ts', import.meta.url), 'utf8')
  const { code } = transformSync(source, { loader: 'ts', format: 'cjs', target: 'node18' })
  const module = { exports: {} }
  const scopedRequire = (id) => {
    if (id === './Logger') return { __esModule: true, default: { info() {}, error() {} } }
    if (id === '@deskthing/types') return require(id)
    throw new Error(`Unexpected fixture dependency: ${id}`)
  }
  const quietConsole = { ...console, log() {}, debug() {}, info() {}, warn() {}, error() {} }
  new Function('require', 'module', 'exports', 'WebSocket', 'console', code)(
    scopedRequire,
    module,
    module.exports,
    FakeSocket,
    quietConsole
  )
  return module.exports.WebSocketManager
}

test('connect reports the connection as soon as the socket opens', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] })
  FakeSocket.created = []
  const WebSocketManager = loadManager()
  const manager = new WebSocketManager('client', 'ws://localhost:8891')
  const statuses = []
  manager.addStatusListener((status) => statuses.push(status))
  const result = manager.connect()
  await Promise.resolve()
  FakeSocket.created[0].open()
  assert.equal(await result, true)
  assert.deepEqual(statuses, ['connected'])
  manager.disconnect()
})

test('a refused connection is reported as failed at once, not after 10 s', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] })
  FakeSocket.created = []
  const WebSocketManager = loadManager()
  const manager = new WebSocketManager('client', 'ws://localhost:8891')
  const result = manager.connect()
  await Promise.resolve()
  FakeSocket.created[0].fail()
  assert.equal(await result, false)
})

test('reconnecting closes a socket that is still opening', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] })
  FakeSocket.created = []
  const WebSocketManager = loadManager()
  const manager = new WebSocketManager('client', 'ws://localhost:8891')
  void manager.connect()
  await Promise.resolve()
  const pending = FakeSocket.created[0]
  assert.equal(pending.readyState, FakeSocket.CONNECTING)
  manager.disconnect()
  await Promise.resolve()
  assert.equal(pending.closed, true)
  assert.equal(pending.onopen, null)
})

test('a message that is not JSON is ignored instead of throwing', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] })
  FakeSocket.created = []
  const WebSocketManager = loadManager()
  const manager = new WebSocketManager('client', 'ws://localhost:8891')
  const received = []
  manager.addListener((message) => received.push(message))
  const result = manager.connect()
  await Promise.resolve()
  const socket = FakeSocket.created[0]
  socket.open()
  await result
  assert.doesNotThrow(() => socket.onmessage({ data: 'not json' }))
  socket.onmessage({ data: JSON.stringify({ app: 'music', type: 'song' }) })
  assert.equal(received.length, 1)
  manager.disconnect()
})
