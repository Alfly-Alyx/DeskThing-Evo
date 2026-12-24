import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fallbackTextTone, getArtworkDrawRect, getRegionTextTone } from '../src/artworkContrast.js'

test('sampling reproduces centered cover crops and contain letterboxing', () => {
  assert.deepEqual(getArtworkDrawRect(500, 500, 800, 344, 'cover'),
    { x: 0, y: -228, width: 800, height: 800 })
  assert.deepEqual(getArtworkDrawRect(500, 500, 800, 344, 'contain'),
    { x: 228, y: 0, width: 344, height: 344 })
  assert.deepEqual(getArtworkDrawRect(1000, 500, 400, 400, 'cover'),
    { x: -200, y: 0, width: 800, height: 400 })
  assert.equal(getArtworkDrawRect(0, 500, 800, 344), null)
})

test('bright and dark sampled regions independently select readable text', () => {
  const bright = getRegionTextTone([255, 255, 255, 255, 240, 230, 210, 255])
  const dark = getRegionTextTone([10, 10, 10, 255, 30, 20, 50, 255])
  assert.equal(bright.color, 'black')
  assert.equal(dark.color, 'white')
  assert.match(bright.shadow, /255, 255, 255/)
  assert.match(dark.shadow, /0, 0, 0/)
})

test('contrast uses linear luminance rather than raw channel brightness', () => {
  assert.equal(getRegionTextTone([110, 110, 110, 255]).color, 'white')
  assert.equal(getRegionTextTone([130, 130, 130, 255]).color, 'black')
  assert.equal(getRegionTextTone([0, 255, 0, 255]).color, 'black')
  assert.equal(getRegionTextTone([0, 0, 255, 255]).color, 'white')
})

test('busy covers receive a stronger opposite veil without using song color hints', () => {
  const busy = getRegionTextTone([0, 0, 0, 255, 255, 255, 255, 255])
  assert.equal(busy.color, 'black')
  assert.equal(busy.scrim, 'rgba(255, 255, 255, 0.24)')
  assert.equal(getRegionTextTone([255, 255, 255, 255]).scrim, 'rgba(255, 255, 255, 0.12)')
})

test('missing or transparent pixels keep the safe fallback and never bias the text color', () => {
  assert.deepEqual(getRegionTextTone([]), fallbackTextTone)
  assert.deepEqual(getRegionTextTone([255, 255, 255, 0]), fallbackTextTone)
  assert.equal(getRegionTextTone([255, 255, 255, 0, 0, 0, 0, 255]).color, 'white')
})
