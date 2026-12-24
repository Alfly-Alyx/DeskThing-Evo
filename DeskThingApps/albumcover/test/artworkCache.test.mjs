import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readdir, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { pruneArtworkCache } from '../server/artworkCache.mjs'
import { createArtworkResolver } from '../server/artworkResolver.mjs'

const HOUR = 60 * 60 * 1000
const NOW = Date.parse('2026-12-24T12:00:00Z')

async function folder(t) {
  const root = await mkdtemp(join(tmpdir(), 'albumcover-cache-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const images = join(root, 'images')
  await mkdir(images)
  const put = async (name, ageHours) => {
    const path = join(images, name)
    await writeFile(path, 'x')
    const time = new Date(NOW - ageHours * HOUR)
    await utimes(path, time, time)
    return path
  }
  return { root, images, put }
}

test('removes only cache copies not served for six hours', async (t) => {
  const f = await folder(t)
  await f.put('0123456789abcdef01234567.jpg', 7)
  await f.put('jriver-350490-9b5a1d598755af25c336aeff.jpg', 8)
  await f.put('aaaaaaaaaaaaaaaaaaaaaaaa.png', 2)
  await f.put('photo-de-vacances.jpg', 100)
  await f.put('0123456789abcdef01234567.txt', 100)
  await mkdir(join(f.images, 'bbbbbbbbbbbbbbbbbbbbbbbb.jpg'))

  const removed = await pruneArtworkCache({ imageDirectory: f.images, maxAgeMs: 6 * HOUR, now: NOW })

  assert.equal(removed, 2)
  assert.deepEqual((await readdir(f.images)).sort(), [
    '0123456789abcdef01234567.txt', 'aaaaaaaaaaaaaaaaaaaaaaaa.png',
    'bbbbbbbbbbbbbbbbbbbbbbbb.jpg', 'photo-de-vacances.jpg'
  ])
})

test('keeps the cover on screen even when it is old', async (t) => {
  const f = await folder(t)
  const shown = await f.put('cccccccccccccccccccccccc.webp', 30)
  assert.equal(await pruneArtworkCache({ imageDirectory: f.images, maxAgeMs: 6 * HOUR, now: NOW, keep: [shown] }), 0)
})

test('a missing folder is not an error', async (t) => {
  const f = await folder(t)
  assert.equal(await pruneArtworkCache({ imageDirectory: join(f.root, 'absent'), maxAgeMs: HOUR, now: NOW }), 0)
})

test('serving a cover again makes it fresh, so a replayed track keeps it', async (t) => {
  const f = await folder(t)
  const source = join(f.root, 'cover.jpg')
  await writeFile(source, Buffer.from([0xff, 0xd8, 0xff, 0xd9]))
  let clock = NOW - 10 * HOUR
  const resolve = createArtworkResolver({ imageDirectory: f.images, now: () => clock,
    findJriver: async () => source, findLocal: async () => null })
  const song = { id: 'jriver:1', artist: 'A', album: 'B' }
  const url = await resolve(song, {})
  clock = NOW - HOUR
  assert.equal(await resolve(song, {}), url)
  assert.equal(resolve.lastServedPath(), join(f.images, url.split('/').pop()))

  assert.equal(await pruneArtworkCache({ imageDirectory: f.images, maxAgeMs: 6 * HOUR, now: NOW }), 0)
  assert.equal(await pruneArtworkCache({ imageDirectory: f.images, maxAgeMs: 6 * HOUR, now: NOW + 6 * HOUR }), 1)
})
