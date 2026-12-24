import assert from 'node:assert/strict'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { findJriverArtwork } from '../server/jriverArtwork.mjs'

const input = {
  id: 'jriver:355398',
  artist: 'Red Hot Chili Peppers',
  album: 'Live In Hyde Park [Disc 1]',
  track_name: 'I Feel Love'
}
const outputDirectory = resolve('test-images')
const artworkPath = join(outputDirectory, 'jriver-355398-0123456789abcdef01234567.jpg')
const options = (response, overrides = {}) => ({
  platform: 'win32', outputDirectory,
  executeFile: async () => ({ stdout: JSON.stringify(response) }),
  ...overrides
})

test('reads exact active JRiver artwork with a hidden bounded process and data-only arguments', async () => {
  const specialInput = { ...input, track_name: 'Title $(Start-Process something); `text` "été"' }
  let calls = 0
  const found = await findJriverArtwork(specialInput, options(null, {
    executeFile: async (executable, args, config) => {
      calls++
      assert.equal(executable, 'powershell.exe')
      assert.equal(config.windowsHide, true)
      assert.equal(config.timeout, 6000)
      assert.equal(config.maxBuffer, 64 * 1024)
      assert.equal(config.shell, undefined)
      assert.ok(args.includes('-NonInteractive'))
      assert.ok(args.includes('-NoProfile'))
      assert.match(args[args.indexOf('-File') + 1], /jriverArtwork\.ps1$/)
      assert.equal(args[args.indexOf('-OutputDirectory') + 1], outputDirectory)
      const request = JSON.parse(Buffer.from(args[args.indexOf('-RequestBase64') + 1], 'base64').toString('utf8'))
      assert.deepEqual(request, specialInput)
      return { stdout: JSON.stringify({ ...specialInput, path: artworkPath }) }
    }
  }))
  assert.equal(found, artworkPath)
  assert.equal(calls, 1)
})

test('does not query another provider, malformed IDs, missing title, or a relative output directory', async () => {
  let calls = 0
  const probe = options(null, { executeFile: async () => { calls++; return { stdout: 'null' } } })
  for (const id of ['spotify:355398', '355398', 'jriver:0', 'jriver:0355398', 'jriver:2147483648', 'jriver:../355398']) {
    assert.equal(await findJriverArtwork({ ...input, id }, probe), null)
  }
  assert.equal(await findJriverArtwork({ ...input, track_name: '' }, probe), null)
  assert.equal(await findJriverArtwork(input, { ...probe, outputDirectory: 'relative' }), null)
  assert.equal(await findJriverArtwork(input, { ...probe, platform: 'linux' }), null)
  assert.equal(calls, 0)
})

test('rejects results from a changed active track, artist, or album', async () => {
  for (const mismatch of [
    { id: 'jriver:723872' }, { track_name: 'Mint Car' },
    { artist: 'The Cure' }, { album: 'One Hot Minute' }
  ]) {
    assert.equal(await findJriverArtwork(input, options({ ...input, ...mismatch, path: artworkPath })), null)
  }
})

test('accepts display normalization while retaining track identity', async () => {
  const response = { ...input, artist: 'RED HOT CHILI PEPPERS', track_name: ' I   Feel Love ', path: artworkPath }
  assert.equal(await findJriverArtwork(input, options(response)), artworkPath)
})

test('standard-client requests without a file key use JRiver identity and all exact metadata', async () => {
  const standardInput = { ...input, id: undefined, device_id: 'fallback:jriver:local' }
  let calls = 0
  const found = await findJriverArtwork(standardInput, options(null, {
    executeFile: async (_executable, args) => {
      calls++
      const request = JSON.parse(Buffer.from(args[args.indexOf('-RequestBase64') + 1], 'base64').toString('utf8'))
      assert.equal(request.id, '')
      assert.equal(request.device_id, 'fallback:jriver:local')
      assert.equal(request.track_name, input.track_name)
      assert.equal(request.artist, input.artist)
      assert.equal(request.album, input.album)
      return { stdout: JSON.stringify({ ...input, path: artworkPath }) }
    }
  }))
  assert.equal(found, artworkPath)
  assert.equal(calls, 1)
})

test('missing file keys require the exact JRiver device and every metadata field', async () => {
  const standardInput = { ...input, id: undefined, device_id: 'fallback:jriver:local' }
  let calls = 0
  const probe = options(null, { executeFile: async () => { calls++; return { stdout: 'null' } } })
  for (const invalid of [
    { device_id: undefined }, { device_id: 'fallback:spotify:local' },
    { artist: '' }, { album: '' }, { track_name: '' },
    { id: '1420104693438' }, { id: 1420104693438 }, { id: 'jriver:invalid' }
  ]) {
    assert.equal(await findJriverArtwork({ ...standardInput, ...invalid }, probe), null)
  }
  assert.equal(calls, 0)
})

test('requests without a key reject mismatched metadata and exports inconsistent with the actual JRiver key', async () => {
  const standardInput = { ...input, id: null, device_id: 'fallback:jriver:local' }
  for (const mismatch of [
    { track_name: 'Mint Car' }, { artist: 'The Cure' }, { album: 'One Hot Minute' },
    { id: '1420104693438' }, { id: 'jriver:2147483648' }, { id: 'jriver:723872' }
  ]) {
    assert.equal(await findJriverArtwork(standardInput, options({ ...input, ...mismatch, path: artworkPath })), null)
  }
  const actualPath = join(outputDirectory, 'jriver-723872-0123456789abcdef01234567.jpg')
  assert.equal(await findJriverArtwork(standardInput, options({ ...input, id: 'jriver:723872', path: actualPath })), actualPath)
  // A valid supplied JRiver key remains authoritative even when the device marker is present.
  assert.equal(await findJriverArtwork({ ...input, device_id: 'fallback:jriver:local' },
    options({ ...input, id: 'jriver:723872', path: actualPath })), null)
})

test('accepts only an exported JPEG inside Album Cover output directory for the requested file', async () => {
  for (const path of [
    join(outputDirectory, '..', 'jriver-355398-0123456789abcdef01234567.jpg'),
    join(outputDirectory, 'nested', 'jriver-355398-0123456789abcdef01234567.jpg'),
    join(outputDirectory, 'jriver-723872-0123456789abcdef01234567.jpg'),
    join(outputDirectory, 'jriver-355398-0123456789abcdef01234567.exe'),
    'jriver-355398-0123456789abcdef01234567.jpg', null
  ]) {
    assert.equal(await findJriverArtwork(input, options({ ...input, path })), null)
  }
})

test('unavailable JRiver, extraction errors, malformed output, and timeout are normal misses', async () => {
  assert.equal(await findJriverArtwork(input, options(null)), null)
  assert.equal(await findJriverArtwork(input, options(null, {
    executeFile: async () => { throw Object.assign(new Error('timed out'), { killed: true }) }
  })), null)
  assert.equal(await findJriverArtwork(input, options(null, {
    executeFile: async () => ({ stdout: 'unexpected output' })
  })), null)
})
