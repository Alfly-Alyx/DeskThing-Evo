// Run from the repository root: node --test DeskThingClient/test/app-navigation.test.mjs
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { beforeEach, test } from 'node:test'

const require = createRequire(new URL('../../DeskThingServer/package.json', import.meta.url))
const React = require('react')
const { renderToStaticMarkup } = require('react-dom/server')
const { transformSync } = require('esbuild')
const { TagTypes, ViewMode, EventMode } = require('@deskthing/types')
const noop = () => {}

function loadModule(relativePath, imports = {}) {
  const source = readFileSync(new URL(relativePath, import.meta.url), 'utf8')
  const { code } = transformSync(source, { loader: 'tsx', format: 'cjs', target: 'node18', jsx: 'automatic' })
  const module = { exports: {} }
  const scopedRequire = (id) => {
    if (Object.hasOwn(imports, id)) return { __esModule: true, ...imports[id] }
    if (['react', 'react/jsx-runtime', 'zustand', '@deskthing/types'].includes(id)) return require(id)
    throw new Error(`Unexpected fixture dependency: ${id}`)
  }
  new Function('require', 'module', 'exports', code)(scopedRequire, module, module.exports)
  return module.exports
}

const navigation = loadModule('../src/utils/appNavigation.ts')
const { getAppLaunchAction, getUnavailableAppFallback, getVisibleApps, SystemApps } = navigation
const app = (name, overrides = {}) => ({
  name, enabled: true, running: true, timeStarted: 0, prefIndex: 0,
  manifest: { id: name, label: name, tags: [] }, ...overrides
})
let settings
let viewChanges
let navigations
let previousEffects
let pendingEffects
let storedPreferences
const settingsHook = Object.assign((selector) => selector(settings), { getState: () => settings })
let socketMessages
let executedActions
const socketState = { send: (message) => socketMessages.push(message) }
const socketHook = Object.assign((selector) => selector(socketState), { getState: () => socketState })
const { useAppStore } = loadModule('../src/stores/appStore.ts', {
  './settingsStore': { useSettingsStore: settingsHook },
  './websocketStore': { default: socketHook },
  '@src/utils/appNavigation': navigation
})
const appHook = Object.assign((selector) => selector(useAppStore.getState()), { getState: () => useAppStore.getState() })
const mappingHook = (selector) => selector({ executeAction: (action) => executedActions.push(action) })
const stores = { useSettingsStore: settingsHook, useAppStore: appHook, useWebSocketStore: socketHook, useMappingStore: mappingHook }
const navigate = (path) => navigations.push(path)
const nullComponent = { default: () => null }
const NavRouter = loadModule('../src/components/nav/Router.tsx', {
  '@src/stores': stores,
  '@src/utils/appNavigation': navigation,
  'react': { ...React, default: React, useEffect: (callback, dependencies) => pendingEffects.push({ callback, dependencies }) },
  'react-router-dom': { useNavigate: () => navigate, Route: () => null, Routes: () => null },
  '../../pages/app': nullComponent,
  '../../pages/landing': nullComponent,
  '@src/pages/nowplaying': nullComponent,
  '@src/pages/settings': nullComponent,
  '@src/pages/dashboard': nullComponent,
  '@src/pages/clock': nullComponent,
  '@src/utils/Logger': { default: { info: noop } }
}).default

// Run the real router effects with React's dependency comparison, without a device or DOM.
function runRouter() {
  pendingEffects = []
  NavRouter()
  const effects = pendingEffects
  effects.forEach(({ callback, dependencies }, index) => {
    const previous = previousEffects[index]
    previousEffects[index] = dependencies
    if (!previous || dependencies.some((value, key) => !Object.is(value, previous[key]))) callback()
  })
}

beforeEach(() => {
  viewChanges = []
  navigations = []
  previousEffects = []
  storedPreferences = JSON.stringify({ onboarding: true, currentView: app('lifething'), appTrayState: ViewMode.HIDDEN, theme: {} })
  socketMessages = []
  executedActions = []
  settings = {
    preferences: JSON.parse(storedPreferences),
    updateCurrentView: (currentView) => {
      viewChanges.push(currentView.name)
      settings.preferences = { ...settings.preferences, currentView }
      storedPreferences = JSON.stringify(settings.preferences)
    },
    updatePreferences: (changes) => { settings.preferences = { ...settings.preferences, ...changes } }
  }
  useAppStore.setState({ apps: [], appsLoaded: false })
})

test('does not discard the persisted app before receiving the initial server list', () => {
  assert.equal(useAppStore.getState().appsLoaded, false)
  runRouter()
  assert.deepEqual(viewChanges, [])
  assert.equal(JSON.parse(storedPreferences).currentView.name, 'lifething')
  assert.deepEqual(navigations, ['/app/lifething'])
})

test('repairs a removed persisted app on the first real list and saves the replacement view', () => {
  runRouter()
  useAppStore.getState().setApps([app('ultimateclock', { prefIndex: 9 }), app('vinylplayer', { prefIndex: 0 })])
  runRouter()
  runRouter()
  assert.deepEqual(viewChanges, ['ultimateclock'])
  assert.equal(JSON.parse(storedPreferences).currentView.name, 'ultimateclock')
  assert.equal(navigations.at(-1), '/app/ultimateclock')
  // The server/tray order wins, not a new local sort by legacy prefIndex.
  assert.deepEqual(useAppStore.getState().apps.map(({ name }) => name), ['ultimateclock', 'vinylplayer'])
})

test('purging LifeThing while open falls back once without affecting other preferences', () => {
  useAppStore.getState().setApps([app('vinylplayer'), app('lifething')])
  runRouter()
  assert.deepEqual(viewChanges, [])
  useAppStore.getState().setApps([app('vinylplayer')])
  runRouter()
  runRouter()
  assert.deepEqual(viewChanges, ['vinylplayer'])
  assert.equal(settings.preferences.appTrayState, ViewMode.HIDDEN)
  useAppStore.getState().setApps([app('vinylplayer')])
  runRouter()
  assert.deepEqual(viewChanges, ['vinylplayer'])
})

test('an authoritative empty list falls back to the safe dashboard', () => {
  useAppStore.getState().setApps([])
  runRouter()
  runRouter()
  assert.deepEqual(viewChanges, ['dashboard'])
  assert.equal(navigations.at(-1), '/dashboard')
})

test('an invalid config received after the app list is also reconciled', () => {
  settings.preferences.currentView = app('vinylplayer')
  useAppStore.getState().setApps([app('vinylplayer')])
  runRouter()
  settings.preferences = { ...settings.preferences, currentView: app('lifething') }
  runRouter()
  runRouter()
  assert.deepEqual(viewChanges, ['vinylplayer'])
})

test('does not bypass onboarding or redirect an available selected app on reorder', () => {
  settings.preferences.onboarding = false
  useAppStore.getState().setApps([app('vinylplayer')])
  runRouter()
  assert.deepEqual(viewChanges, [])
  assert.equal(navigations.at(-1), '/')
  settings.preferences = { ...settings.preferences, onboarding: true, currentView: app('vinylplayer') }
  runRouter()
  useAppStore.getState().setApps([app('ultimateclock'), app('vinylplayer')])
  runRouter()
  assert.deepEqual(viewChanges, [])
})

for (const name of SystemApps) {
  test(`list updates preserve built-in ${name} and any existing settings route parameters`, () => {
    settings.preferences.currentView = app(name)
    runRouter()
    navigations = []
    useAppStore.getState().setApps([app('vinylplayer')])
    runRouter()
    useAppStore.getState().setApps([])
    runRouter()
    assert.deepEqual(viewChanges, [])
    assert.deepEqual(navigations, [], 'list updates must not navigate and strip the current query string')
  })
}

test('disabled and background-only apps are neither fallback views nor drawer entries', () => {
  const apps = [
    app('disabled', { enabled: false }),
    app('utility', { manifest: { tags: [TagTypes.UTILITY_ONLY] } }),
    app('audio', { manifest: { tags: [TagTypes.AUDIO_SOURCE] } }),
    app('visual-audio', { manifest: { tags: [TagTypes.AUDIO_SOURCE, TagTypes.WEB_APP_ONLY] } }),
    app('vinylplayer')
  ]
  assert.deepEqual(getVisibleApps(apps).map(({ name }) => name), ['visual-audio', 'vinylplayer'])
  assert.equal(getUnavailableAppFallback('disabled', apps, true).name, 'visual-audio')
  assert.equal(getUnavailableAppFallback('audio', apps, true).name, 'visual-audio')
  assert.equal(getUnavailableAppFallback('lifething', apps.slice(0, 3), true).name, 'dashboard')
  useAppStore.getState().setApps(apps)
  assert.deepEqual(useAppStore.getState().apps.map(({ name }) => name), ['visual-audio', 'vinylplayer'])
})

const TrayContent = loadModule('../src/overlay/AppTray/TrayContent.tsx', {
  '@src/stores': stores,
  './AppButton': { default: ({ app }) => React.createElement('button', { 'data-app': app.name }, app.name) },
  '@src/components/ui/Key': { default: () => null }
}).default

test('the full drawer renders every visual app beyond four and six, with scrolling and stable server order', () => {
  const names = ['vinylplayer', 'ultimateclock', 'albumcover', 'screenshot', 'fifth', 'sixth', 'seventh', 'eighth']
  useAppStore.getState().setApps(names.map((name) => app(name)))
  settings.preferences.appTrayState = ViewMode.FULL
  const markup = renderToStaticMarkup(React.createElement(TrayContent))
  assert.deepEqual([...markup.matchAll(/data-app="([^"]+)"/g)].map((match) => match[1]), names)
  assert.match(markup, /min-h-0 flex-1 overflow-y-auto/)
  assert.match(markup, /pb-28/)
  assert.doesNotMatch(markup, /overflow-hidden/)
  assert.equal(useAppStore.getState().apps.length, 8)
})

test('at 800×480 the full drawer reserves enough scroll space for the last row above its floating footer', () => {
  useAppStore.getState().setApps(Array.from({ length: 12 }, (_, index) => app(`app-${index}`)))
  settings.preferences.appTrayState = ViewMode.FULL
  const markup = renderToStaticMarkup(React.createElement(TrayContent))
  const traySource = readFileSync(new URL('../src/overlay/AppTray/index.tsx', import.meta.url), 'utf8')
  assert.match(markup, /md:grid-cols-4/)
  assert.match(markup, /pb-28/)
  assert.match(traySource, /h-14[^\n]+mb-5[^\n]+absolute bottom-0/)
  const viewportHeight = 480
  const floatingFooterTop = viewportHeight - (14 + 5) * 4
  const lastRowBottomAtMaximumScroll = viewportHeight - 28 * 4
  assert.ok(lastRowBottomAtMaximumScroll <= floatingFooterTop,
    '112px of bottom scroll padding must keep the last row above the 76px floating footer')
})

const { ActionHandler } = loadModule('../src/utils/serverActionHandler.ts', {
  '../stores': { ...stores, useMusicStore: {}, useMappingStore: {} },
  '@src/stores/actionStore': { useActionStore: {} },
  './appNavigation': navigation,
  './Logger': { default: { info: noop, warn: noop } }
})

test('the four physical shortcuts still select only the first four apps without limiting the drawer list', () => {
  const apps = ['vinylplayer', 'ultimateclock', 'albumcover'].map((name) => app(name))
  apps.push(app('screenshot', { manifest: { id: 'screenshot', label: 'Screenshot', tags: [], launchAction: 'capture' } }))
  apps.push(app('fifth'), app('sixth'))
  useAppStore.getState().setApps(apps)
  for (let index = 0; index < 3; index++) {
    ActionHandler.getInstance().Pref({ source: 'server', id: 'pref', value: String(index) })
    assert.equal(settings.preferences.currentView.name, apps[index].name)
    assert.equal(settings.preferences.appTrayState, ViewMode.HIDDEN)
  }
  ActionHandler.getInstance().Pref({ source: 'server', id: 'pref', value: '3' })
  assert.equal(settings.preferences.currentView.name, 'albumcover', 'a capture keeps the visible app')
  assert.deepEqual(socketMessages.at(-1), {
    type: 'action', app: 'server', payload: { id: 'capture', source: 'screenshot', enabled: true }
  })
  assert.deepEqual(useAppStore.getState().apps.map(({ name }) => name), apps.map(({ name }) => name))
})

test('only a safe explicit launchAction manifest extension becomes an app action', () => {
  assert.deepEqual(getAppLaunchAction(app('shot', { manifest: { launchAction: 'capture-now' } })),
    { id: 'capture-now', source: 'shot', enabled: true })
  for (const launchAction of ['', '../capture', 'capture now', 'x'.repeat(65), 42]) {
    assert.equal(getAppLaunchAction(app('shot', { manifest: { launchAction } })), undefined)
  }
})

test('the apps button opens the full drawer from both hidden and peek modes, then closes it', async () => {
  for (const state of [ViewMode.HIDDEN, ViewMode.PEEK]) {
    settings.preferences.appTrayState = state
    await ActionHandler.getInstance().runAction({ source: 'server', id: 'appslist', value: 'toggle' })
    assert.equal(settings.preferences.appTrayState, ViewMode.FULL)
    await ActionHandler.getInstance().runAction({ source: 'server', id: 'appslist', value: 'toggle' })
    assert.equal(settings.preferences.appTrayState, ViewMode.HIDDEN)
  }
})

let clickedButton
const AppButton = loadModule('../src/overlay/AppTray/AppButton.tsx', {
  '@src/stores': stores,
  '@src/utils/appNavigation': navigation,
  '@src/components/ui/ActionIcon': { default: () => null },
  '@src/components/ui/Button': { default: ({ onClick, children }) => { clickedButton = onClick; return React.createElement('button', null, children) } }
}).default

test('touching an app beyond the fourth slot selects it and closes the full drawer', () => {
  useAppStore.setState({ getAppIcon: () => '/icon.svg' })
  settings.preferences.appTrayState = ViewMode.FULL
  renderToStaticMarkup(React.createElement(AppButton, { app: app('seventh') }))
  clickedButton()
  assert.deepEqual(viewChanges, ['seventh'])
  assert.equal(settings.preferences.appTrayState, ViewMode.HIDDEN)
})

test('touching an action app runs its declared action, closes the drawer and preserves the page', () => {
  useAppStore.setState({ getAppIcon: () => '/icon.svg' })
  settings.preferences.currentView = app('albumcover')
  settings.preferences.appTrayState = ViewMode.FULL
  renderToStaticMarkup(React.createElement(AppButton, { app: app('screenshot', {
    manifest: { id: 'screenshot', label: 'Screenshot', tags: [], launchAction: 'capture' }
  }) }))
  clickedButton()
  assert.deepEqual(executedActions, [{ id: 'capture', source: 'screenshot', enabled: true }])
  assert.equal(settings.preferences.currentView.name, 'albumcover')
  assert.equal(settings.preferences.appTrayState, ViewMode.HIDDEN)
})

test('the existing physical profile binds Escape to the drawer and Digit1–4 to the four shortcut indexes', () => {
  const { defaults: defaultMapping } = loadModule('../src/assets/defaultMapping.ts')
  assert.equal(defaultMapping.mapping.Escape[EventMode.PressShort].id, 'appslist')
  assert.equal(defaultMapping.mapping.Escape[EventMode.PressShort].value, 'toggle')
  for (let index = 0; index < 4; index++) {
    const mapping = defaultMapping.mapping[`Digit${index + 1}`][EventMode.PressShort]
    assert.equal(mapping.id, 'pref')
    assert.equal(mapping.value, String(index))
  }
})
