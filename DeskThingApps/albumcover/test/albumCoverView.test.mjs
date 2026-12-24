import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { test } from 'node:test'
import * as artworkHelpers from '../src/albumCover.js'
import * as contrastHelpers from '../src/artworkContrast.js'

const require = createRequire(import.meta.url)
const React = require('react')
const { renderToStaticMarkup } = require('react-dom/server')
const { transformSync } = require('esbuild')
const hookSource = readFileSync(new URL('../src/useArtworkContrast.ts', import.meta.url), 'utf8')
const hookModule = { exports: {} }
new Function('require', 'module', 'exports',
  transformSync(hookSource, { loader: 'ts', format: 'cjs', target: 'node18' }).code)(id => {
    if (id === 'react') return React
    if (id === './artworkContrast.js') return contrastHelpers
    throw new Error(`Unexpected dependency in the contrast hook: ${id}`)
  }, hookModule, hookModule.exports)
const source = readFileSync(new URL('../src/AlbumCoverView.tsx', import.meta.url), 'utf8')
const css = readFileSync(new URL('../src/style.css', import.meta.url), 'utf8')
const { code } = transformSync(source, { loader: 'tsx', format: 'cjs', target: 'node18', jsx: 'automatic' })
const module = { exports: {} }
const scopedRequire = id => {
  if (id === './albumCover.js') return artworkHelpers
  if (id === './useArtworkContrast') return hookModule.exports
  if (id === 'react/jsx-runtime') return require(id)
  throw new Error(`Unexpected dependency in the pure render fixture: ${id}`)
}
new Function('require', 'module', 'exports', code)(scopedRequire, module, module.exports)
const AlbumCoverView = module.exports.default
const render = props => renderToStaticMarkup(React.createElement(AlbumCoverView, { artwork: null, ...props }))
const song = { album: 'Regional At Best', track_name: 'House Of Gold (Bonus Track)', artist: 'Twenty One Pilots' }

test('Vinyl metadata order and clock are kept above centered album art', () => {
  const html = render({ song, clock: '1:50 PM', artwork: 'https://example.test/cover.jpg' })
  const labels = ['Regional At Best', 'House Of Gold (Bonus Track)', 'Twenty One Pilots']
  assert.ok(html.indexOf(labels[0]) < html.indexOf(labels[1]))
  assert.ok(html.indexOf(labels[1]) < html.indexOf(labels[2]))
  assert.match(html, /album-cover__clock[^>]*>1:50 PM<\/p>/)
  assert.match(html, /object-fit:cover;object-position:50% 50%/)
  assert.match(html, /data-media-text/)
  assert.doesNotMatch(html, /<button|vinyl\.svg|animate-spin|<canvas/)
})

test('metadata remains visible without an image or after an image error', () => {
  const html = render({ song, artwork: null })
  assert.doesNotMatch(html, /<img/)
  for (const value of Object.values(song)) assert.ok(html.includes(value))
  assert.match(html, /style="color:white"/)
})

test('placeholder-only metadata and absent clock create no false visible labels', () => {
  const html = render({ song: { album: 'Unknown / No Album', track_name: 'NothingNothing', artist: 'No Artist' } })
  assert.doesNotMatch(html, /<p|<img|Nothing|Unknown|No Artist|XX:XX/)
})

test('whole-image option keeps metadata and the centered full artwork', () => {
  const html = render({ song, artwork: 'https://example.test/cover.jpg', settings: { imageFit: { value: 'contain' } } })
  assert.match(html, /object-fit:contain;object-position:50% 50%/)
  assert.ok(html.includes(song.track_name))
})

test('long titles are safely rendered with bounded wrapping, never injected as markup', () => {
  const title = `${'A very long title '.repeat(30)}<script>alert(1)</script>`
  const html = render({ song: { ...song, track_name: title } })
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/)
  assert.doesNotMatch(html, /<script/)
  assert.match(css, /overflow-wrap:\s*break-word/)
  assert.match(css, /-webkit-line-clamp:\s*2/)
  assert.match(css, /max-width:\s*100%/)
})

test('text sizes, weights, clock position and centering match Vinyl', () => {
  for (const [name, size, lineHeight, weight] of [['album', 20, 28, 300], ['title', 36, 40, 700], ['artist', 30, 36, 400]]) {
    const block = css.match(new RegExp(`\\.album-cover__${name}\\s*\\{([^}]+)\\}`))?.[1]
    assert.ok(block)
    assert.match(block, new RegExp(`font-size:\\s*${size}px`))
    assert.match(block, new RegExp(`line-height:\\s*${lineHeight}px`))
    assert.match(block, new RegExp(`font-weight:\\s*${weight}`))
  }
  assert.match(css, /top:\s*8px/)
  assert.match(css, /padding:\s*32px/)
  assert.match(css, /justify-content:\s*center/)
  assert.match(css, /align-items:\s*center/)
  assert.doesNotMatch(css, /@keyframes|animation:|transform:\s*rotate/)
})
