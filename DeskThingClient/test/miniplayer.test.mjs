// Run from the repository root: node --test DeskThingClient/test/miniplayer.test.mjs
// Reuse the server's existing development dependencies; no device or browser is needed.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { beforeEach, test } from 'node:test'

const require = createRequire(new URL('../../DeskThingServer/package.json', import.meta.url))
const React = require('react')
const { renderToStaticMarkup } = require('react-dom/server')
const { transformSync } = require('esbuild')
const { ViewMode } = require('@deskthing/types')

let preferences
let song
const noop = () => {}
const musicActions = {
  previous: noop,
  next: noop,
  play: noop,
  pause: noop,
  setShuffle: noop,
  setRepeat: noop
}
const stores = {
  useSettingsStore: (selector) => selector({ preferences, updatePreferences: noop }),
  useMusicStore: (selector) => selector({ song, ...musicActions }),
  useMappingStore: (selector) => selector({ getButtonAction: () => undefined })
}

function loadComponent(relativePath, imports) {
  const source = readFileSync(new URL(relativePath, import.meta.url), 'utf8')
  const { code } = transformSync(source, {
    loader: 'tsx', format: 'cjs', target: 'node18', jsx: 'automatic'
  })
  const module = { exports: {} }
  const scopedRequire = (id) => {
    if (Object.prototype.hasOwnProperty.call(imports, id)) {
      return { __esModule: true, ...imports[id] }
    }
    if (id === 'react' || id === 'react/jsx-runtime' || id === '@deskthing/types') return require(id)
    throw new Error(`Unexpected dependency in render fixture: ${id}`)
  }
  new Function('require', 'module', 'exports', code)(scopedRequire, module, module.exports)
  return module.exports
}

const { hasDisplayableMediaTitle } = loadComponent('../src/utils/mediaTitle.ts', {})
const icon = (name) => () => React.createElement('svg', { 'data-test-icon': name })
const Miniplayer = loadComponent('../src/overlay/Miniplayer/Miniplayer.tsx', {
  '@src/assets/Icons': {
    IconArrowDown: icon('arrow-down'),
    IconPause: icon('pause'),
    IconPlay: icon('play')
  },
  '@src/components/ui/Key': { default: () => null },
  '@src/stores': stores,
  './ProgressBar': {
    default: () => React.createElement('div', { 'data-test-progress': true })
  },
  '@src/components/ui/Button': { default: (props) => React.createElement('button', props) },
  '@src/utils/mediaTitle': { hasDisplayableMediaTitle }
}).default

const nullComponent = { default: () => null }
const Overlays = loadComponent('../src/overlay/index.tsx', {
  '@src/stores': stores,
  './AppTray': nullComponent,
  './Miniplayer/Miniplayer': { default: Miniplayer },
  './Notification': nullComponent,
  './SelectionWheel': nullComponent,
  './Volume': nullComponent,
  '@src/stores/actionStore': { useActionStore: (selector) => selector({ wheelState: null }) },
  './YouAreHere': nullComponent,
  './ConnectionStatus': { ServerStatus: () => null },
  './ScreenSaver/ScreenSaverWrapper': nullComponent
}).default

beforeEach(() => {
  preferences = {
    miniplayer: { state: ViewMode.PEEK, visible: true, position: 'bottom' },
    theme: { scale: 'medium', background: '#000000' },
    currentView: { name: 'vinylplayer' },
    showPullTabs: false,
    onboarding: true,
    evoPlaybackControlsStyle: 'photo'
  }
  song = { track_name: 'A real song', is_playing: true, repeat_state: 'off' }
})

const renderPlayer = () => renderToStaticMarkup(React.createElement(Miniplayer))
const renderOverlays = () =>
  renderToStaticMarkup(React.createElement(Overlays, null, React.createElement('main', null, 'App')))

for (const style of ['photo', 'legacy']) {
  test(`${style} playback bar is identical on every app and system page`, () => {
    preferences.evoPlaybackControlsStyle = style
    const vinylMarkup = renderPlayer()
    assert.match(vinylMarkup, new RegExp(`data-evo-playback-style="${style}"`))
    for (const name of ['image', 'clock', 'dashboard', 'settings', 'nowplaying', 'third-party-app']) {
      preferences.currentView = { name, manifest: { isAudioSource: false } }
      assert.equal(renderPlayer(), vinylMarkup, `${name} must retain the VinylPlayer bar`)
    }
    preferences.currentView = { name: 'audio-app', manifest: { isAudioSource: true } }
    assert.equal(renderPlayer(), vinylMarkup)
  })
}

test('photo controls retain their order, existing large play/pause button, and progress above', () => {
  const markup = renderPlayer()
  const labels = [...markup.matchAll(/aria-label="([^"]+)"/g)].map((match) => match[1])
  assert.deepEqual(labels, ['Lecture aléatoire', 'Piste précédente', 'Pause', 'Piste suivante', 'Répétition'])
  assert.match(markup, /h-\[104px\] w-\[104px\]/)
  assert.ok(markup.indexOf('data-test-progress') < markup.indexOf('data-evo-playback-controls'))
  song = { ...song, is_playing: false }
  assert.match(renderPlayer(), /aria-label="Lecture"/)
  assert.match(renderPlayer(), /data-test-icon="play"/)
})

test('missing style preference keeps the existing photo default', () => {
  delete preferences.evoPlaybackControlsStyle
  assert.match(renderPlayer(), /data-evo-playback-style="photo"/)
})

test('global scale and collapsed state remain effective on non-audio pages', () => {
  preferences.currentView = { name: 'image' }
  for (const [scale, height] of [['small', 'h-16'], ['medium', 'h-32'], ['large', 'h-48']]) {
    preferences.theme.scale = scale
    assert.match(renderPlayer(), new RegExp(`class="${height} transition-\\[height\\]`))
  }
  preferences.miniplayer.state = ViewMode.HIDDEN
  const collapsed = renderPlayer()
  assert.match(collapsed, /class="h-0 transition-\[height\] overflow-hidden/)
  assert.match(collapsed, /data-test-progress/)
})

test('global visibility and onboarding still control the shared overlay', () => {
  preferences.currentView = { name: 'clock' }
  assert.match(renderOverlays(), /data-evo-playback-controls/)
  preferences.miniplayer.visible = false
  assert.doesNotMatch(renderOverlays(), /data-evo-playback-controls/)
  preferences.miniplayer.visible = true
  preferences.onboarding = false
  assert.doesNotMatch(renderOverlays(), /data-evo-playback-controls/)
})

test('existing no-media and unsupported left-position guards are preserved', () => {
  for (const track_name of ['', 'Nothing', 'No song', undefined]) {
    song = { ...song, track_name }
    assert.equal(renderPlayer(), '')
  }
  song = { ...song, track_name: 'A real song' }
  preferences.miniplayer.position = 'left'
  assert.equal(renderPlayer(), '')
})
