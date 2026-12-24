import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createArtworkResolver } from '../server/artworkResolver.mjs'

const input = { id: 'jriver:355398', artist: 'Red Hot Chili Peppers', album: 'Live In Hyde Park [Disc 1]' }

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'albumcover-resolver-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const source = join(root, 'embedded.jpg')
  await writeFile(source, Buffer.from([0xff, 0xd8, 0xff, 0xd9]))
  return { root, source, imageDirectory: join(root, 'images') }
}

test('uses exact JRiver artwork even when the named album cache has no image', async (t) => {
  const f = await fixture(t)
  let localCalls = 0
  const resolve = createArtworkResolver({ ...f,
    findJriver: async (song) => { assert.deepEqual(song, input); return f.source },
    findLocal: async () => { localCalls++; return null }
  })
  const url = await resolve(input, {})
  assert.match(url, /^\/resource\/image\/albumcover\/[a-f0-9]{24}\.jpg$/)
  assert.deepEqual(await readFile(join(f.imageDirectory, url.split('/').pop())), await readFile(f.source))
  assert.equal(localCalls, 0)
})

test('deduplicates concurrent clients and permits a retry after a temporary miss', async (t) => {
  const f = await fixture(t)
  let clock = 0
  let calls = 0
  let finish
  const resolve = createArtworkResolver({ ...f, now: () => clock,
    findJriver: () => { calls++; return new Promise((done) => { finish = done }) },
    findLocal: async () => null
  })
  const first = resolve(input, {})
  const concurrent = resolve(input, {})
  while (!finish) await new Promise((done) => setImmediate(done))
  finish(null)
  assert.deepEqual(await Promise.all([first, concurrent]), [null, null])
  assert.equal(calls, 1)
  assert.equal(await resolve(input, {}), null)
  assert.equal(calls, 1)
  clock = 2000
  finish = null
  const retry = resolve(input, {})
  while (!finish) await new Promise((done) => setImmediate(done))
  finish(f.source)
  assert.ok(await retry)
  assert.equal(calls, 2)
})

test('respects an explicit folder and disabled fallback settings', async (t) => {
  const f = await fixture(t)
  let localCalls = 0
  let jriverCalls = 0
  const resolve = createArtworkResolver({ ...f,
    findJriver: async () => { jriverCalls++; return null },
    findLocal: async (_song, options) => {
      localCalls++
      assert.equal(options.configuredDirectory, f.root)
      return f.source
    }
  })
  assert.ok(await resolve(input, { artworkDirectory: { value: f.root } }))
  assert.equal(await resolve(input, { localArtworkFallback: { value: false } }), null)
  assert.equal(localCalls, 1)
  assert.equal(jriverCalls, 0)
})

test('recreates a cached image after it disappears and changes the URL when its bytes change', async (t) => {
  const f = await fixture(t)
  let calls = 0
  const resolve = createArtworkResolver({ ...f,
    findJriver: async () => { calls++; return f.source }, findLocal: async () => null
  })
  const oldUrl = await resolve(input, {})
  await rm(join(f.imageDirectory, oldUrl.split('/').pop()))
  await writeFile(f.source, Buffer.from([0xff, 0xd8, 1, 0xff, 0xd9]))
  assert.notEqual(await resolve(input, {}), oldUrl)
  assert.equal(calls, 2)
})

test('serves a JRiver cover already extracted into the served folder without a second copy', async (t) => {
  const f = await fixture(t)
  const { mkdir, readdir } = await import('node:fs/promises')
  await mkdir(f.imageDirectory, { recursive: true })
  const extracted = join(f.imageDirectory, 'jriver-355398-cdae067aa8fbb2ce59c891db.jpg')
  await writeFile(extracted, Buffer.from([0xff, 0xd8, 0xff, 0xd9]))
  const resolve = createArtworkResolver({ ...f,
    findJriver: async () => extracted,
    findLocal: async () => null
  })
  const url = await resolve(input, {})
  assert.equal(url, '/resource/image/albumcover/jriver-355398-cdae067aa8fbb2ce59c891db.jpg')
  assert.deepEqual(await readdir(f.imageDirectory), ['jriver-355398-cdae067aa8fbb2ce59c891db.jpg'])
})
