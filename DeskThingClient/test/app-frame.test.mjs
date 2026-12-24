// Run from the repository root: node --test DeskThingClient/test/app-frame.test.mjs
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { test } from 'node:test'

const require = createRequire(new URL('../../DeskThingServer/package.json', import.meta.url))
const { transformSync } = require('esbuild')
const types = require('@deskthing/types')

// A minimal hooks runtime: effects run again only when their dependencies
// change, as in React, so a stale closure shows up as it would on the device.
function createReact() {
  let hooks = []
  let index = 0
  const pending = []
  return {
    get refs() {
      return hooks.filter((hook) => hook && 'current' in hook)
    },
    render(component, props) {
      index = 0
      const output = component(props)
      while (pending.length) pending.shift()()
      return output
    },
    module: {
      __esModule: true,
      useRef: (initial) => {
        const slot = index++
        if (!hooks[slot]) hooks[slot] = { current: initial }
        return hooks[slot]
      },
      useEffect: (effect, deps) => {
        const slot = index++
        const previous = hooks[slot]
        const changed =
          !previous || !deps || deps.length !== previous.deps.length ||
          deps.some((value, i) => !Object.is(value, previous.deps[i]))
        if (!changed) return
        hooks[slot] = { deps: deps ?? [] }
        pending.push(() => {
          previous?.cleanup?.()
          hooks[slot].cleanup = effect()
        })
      }
    }
  }
}

function loadWebPage(state) {
  const source = readFileSync(new URL('../src/pages/app/Web.tsx', import.meta.url), 'utf8')
  const { code } = transformSync(source, {
    loader: 'tsx', format: 'cjs', target: 'node18', jsx: 'automatic'
  })
  const react = createReact()
  const selectorHook = (key) => (selector) => selector(state[key])
  const stores = {
    useAppStore: selectorHook('app'),
    useMappingStore: selectorHook('mapping'),
    useMusicStore: selectorHook('music'),
    useSettingsStore: selectorHook('settings'),
    useWebSocketStore: selectorHook('socket')
  }
  const scopedRequire = (id) => {
    if (id === '@src/stores') return { __esModule: true, ...stores }
    if (id === '@src/stores/timeStore') return { __esModule: true, useTimeStore: selectorHook('time') }
    if (id === '@src/components/TimeUpdater') return { __esModule: true, TimeUpdater: () => null }
    if (id === '@src/types') return { __esModule: true }
    if (id === '@src/utils/Logger') return { __esModule: true, default: { log() {}, error() {} } }
    if (id === '@deskthing/types') return types
    if (id === 'react') return react.module
    if (id === 'react/jsx-runtime') {
      return { __esModule: true, jsx: () => null, jsxs: () => null, Fragment: 'fragment' }
    }
    throw new Error(`Unexpected fixture dependency: ${id}`)
  }
  const module = { exports: {} }
  new Function('require', 'module', 'exports', code)(scopedRequire, module, module.exports)
  return { WebPage: module.exports.default, react }
}

function createWindow() {
  const listeners = new Set()
  return {
    addEventListener: (type, listener) => type === 'message' && listeners.add(listener),
    removeEventListener: (type, listener) => listeners.delete(listener),
    dispatch: (event) => listeners.forEach((listener) => listener(event))
  }
}

test('an app asking for the song gets the current one, not the one from when it opened', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const posted = []
  const frameWindow = { postMessage: (data, target) => posted.push({ data, target }) }
  const state = {
    app: { appSettings: {}, apps: [] },
    mapping: { getActionUrl() {}, getKeyUrl() {}, executeAction() {}, executeKey() {} },
    music: { song: { id: 'a', track_name: 'First' } },
    settings: { manifest: { context: { ip: 'localhost', port: 8891 } } },
    socket: { addListener: () => () => {}, send() {} },
    time: { currentTimeFormatted: '' }
  }
  const fakeWindow = createWindow()
  globalThis.window = fakeWindow
  t.after(() => delete globalThis.window)
  const { WebPage, react } = loadWebPage(state)

  react.render(WebPage, { currentView: 'albumcover' })
  // The first ref of the component is the iframe's: attach a frame to it, as
  // React does once the iframe is in the page.
  react.refs[0].current = { contentWindow: frameWindow }
  // The song changes after the view opened.
  state.music = { song: { id: 'b', track_name: 'Second' } }
  react.render(WebPage, { currentView: 'albumcover' })

  posted.length = 0
  fakeWindow.dispatch({
    origin: 'http://localhost:8891',
    source: frameWindow,
    data: { payload: { app: 'client', type: 'get', request: 'music' } }
  })
  assert.equal(posted.length, 1)
  assert.equal(posted[0].data.payload.track_name, 'Second')
  // Sent only to the app served by DeskThing.
  assert.equal(posted[0].target, 'http://localhost:8891')

  // A message without payload, or from another frame, is ignored.
  assert.doesNotThrow(() =>
    fakeWindow.dispatch({ origin: 'http://localhost:8891', source: frameWindow, data: {} })
  )
  posted.length = 0
  fakeWindow.dispatch({
    origin: 'http://localhost:8891',
    source: {},
    data: { payload: { app: 'client', type: 'get', request: 'music' } }
  })
  assert.equal(posted.length, 0)
})
