// Exercise the real TypeScript bridge with fake pipes and processes only.
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

const require = createRequire(new URL('../package.json', import.meta.url))
const sourceUrl = new URL('../server/windowsMediaBridge.ts', import.meta.url)
const source = readFileSync(sourceUrl, 'utf8').replaceAll('import.meta.url', JSON.stringify(sourceUrl.href))
const { code } = require('esbuild').transformSync(source, { loader: 'ts', format: 'cjs', target: 'node18' })
const flush = async () => { for (let i = 0; i < 8; i++) await Promise.resolve() }

function fixture() {
  let now = 0
  let timerId = 0
  const timers = new Map()
  const children = []
  const logs = []
  class FakeChild extends EventEmitter {
    killed = false
    requests = []
    stderr = new EventEmitter()
    stdout = new EventEmitter()
    stdin = Object.assign(new EventEmitter(), {
      writable: true,
      write: data => {
        if (this.throwOnWrite) throw new Error('broken pipe')
        this.requests.push(JSON.parse(data))
      }
    })
    lines = Object.assign(new EventEmitter(), { close() {} })
    kill() { this.killed = true; return true }
    respond(index, value) {
      this.lines.emit('line', JSON.stringify({ requestId: this.requests[index].requestId, ok: true, ...value }))
    }
  }
  const boundaries = {
    'node:child_process': { spawn: (file, args, options) => {
      assert.equal(file, 'powershell.exe')
      assert.deepEqual(options, { windowsHide: true })
      assert.equal(args.at(-1), fileURLToPath(new URL('../server/windowsMediaBridge.ps1', import.meta.url)))
      const child = new FakeChild()
      children.push(child)
      return child
    } },
    'node:readline': { createInterface: ({ input }) => children.find(c => c.stdout === input).lines },
    'node:url': { fileURLToPath }
  }
  const module = { exports: {} }
  new Function('require', 'module', 'exports', 'process', 'setTimeout', 'clearTimeout', 'console', code)(
    id => {
      assert.ok(id in boundaries, `Unexpected OS dependency: ${id}`)
      return boundaries[id]
    }, module, module.exports, { platform: 'win32' },
    (callback, delay) => { const id = ++timerId; timers.set(id, {at: now + delay, callback}); return id },
    id => timers.delete(id),
    { info: message => logs.push(message), warn: message => logs.push(message) }
  )
  return {
    bridge: new module.exports.WindowsMediaBridge(), BridgeClass: module.exports.WindowsMediaBridge, children, timers, logs,
    async tick(duration) {
      const until = now + duration
      while (true) {
        const next = [...timers].filter(([, t]) => t.at <= until).sort((a, b) => a[1].at - b[1].at)[0]
        if (!next) break
        now = next[1].at
        timers.delete(next[0])
        next[1].callback()
        await flush()
      }
      now = until
      await flush()
    }
  }
}

test('identical concurrent timeline reads share one request, with no result cache', async () => {
  const f = fixture()
  const first = f.bridge.getTimeline('firefox.exe')
  const second = f.bridge.getTimeline('firefox.exe')
  const child = f.children[0]
  assert.equal(child.requests.length, 1)
  child.respond(0, { durationMs: 100000, positionMs: 10000, isPlaying: true })
  assert.deepEqual(await first, await second)
  const fresh = f.bridge.getTimeline('firefox.exe')
  assert.equal(child.requests.length, 2)
  child.respond(1, { durationMs: 100000, positionMs: 11000, isPlaying: true })
  assert.equal((await fresh).positionMs, 11000)
  assert.equal(f.timers.size, 0)
})

test('different sessions and different read commands are never merged', async () => {
  const f = fixture()
  const reads = [f.bridge.getTimeline('firefox.exe'), f.bridge.getTimeline('MediaMonkey.exe'), f.bridge.getCurrentSession()]
  const child = f.children[0]
  assert.equal(child.requests.length, 3)
  child.respond(0, { durationMs: 1000, positionMs: 10, isPlaying: false })
  child.respond(1, { durationMs: 2000, positionMs: 20, isPlaying: true })
  child.respond(2, { id: 'MediaMonkey.exe', isPlaying: true })
  const values = await Promise.all(reads)
  assert.equal(values[0].positionMs, 10)
  assert.equal(values[1].positionMs, 20)
  assert.equal(values[2].id, 'MediaMonkey.exe')
})

for (const [method, response] of [
  ['getCurrentSession', {id:'firefox.exe',isPlaying:false}],
  ['getActiveAudioPlayer', {process:'MediaMonkey.exe',title:'Song',windowHandle:1,peak:0}],
  ['getRunningLegacyPlayers', {players:['jriver','wmp']}],
  ['getJriverStatus', {id:'jriver:1',title:'Song',durationMs:1000,positionMs:0}],
  ['getWmpStatus', {id:'wmp:1',title:'Song',durationMs:1000,positionMs:0}],
  ['getMediaMonkeyStatus', {id:'mm:1',title:'Song',durationMs:1000,positionMs:0}]
]) {
  test(`${method} coalesces concurrent reads only`, async () => {
    const f = fixture()
    const reads = [f.bridge[method](), f.bridge[method]()]
    assert.equal(f.children[0].requests.length, 1)
    f.children[0].respond(0, response)
    const values = await Promise.all(reads)
    assert.deepEqual(values[0], values[1])
    assert.ok(values[0])
  })
}

test('a seek invalidates a pending read immediately; completion of the old read cannot remove the new one', async () => {
  const f = fixture()
  const before = f.bridge.getTimeline('firefox.exe')
  const seek = f.bridge.command('seek', 'firefox.exe', 90000)
  const after = f.bridge.getTimeline('firefox.exe')
  const child = f.children[0]
  assert.deepEqual(child.requests.map(r => r.command), ['timeline', 'seek', 'timeline'])
  child.respond(0, { durationMs: 100000, positionMs: 10000, isPlaying: true })
  assert.equal((await before).positionMs, 10000)
  const overlappingAfter = f.bridge.getTimeline('firefox.exe')
  assert.equal(child.requests.length, 3)
  child.respond(1, {})
  child.respond(2, { durationMs: 100000, positionMs: 90000, isPlaying: true })
  assert.equal(await seek, true)
  assert.equal((await after).positionMs, 90000)
  assert.equal((await overlappingAfter).positionMs, 90000)
})

test('consecutive play, pause and seek commands are always sent independently', async () => {
  const f = fixture()
  const commands = [f.bridge.jriverCommand('play'), f.bridge.jriverCommand('play'), f.bridge.wmpCommand('pause'), f.bridge.mediaMonkeyCommand('seek', 1000), f.bridge.mediaMonkeyCommand('seek', 1000)]
  const child = f.children[0]
  assert.deepEqual(child.requests.map(r => r.command), ['jriver_play','jriver_play','wmp_pause','mediamonkey_seek','mediamonkey_seek'])
  for (let i = 0; i < commands.length; i++) child.respond(i, {})
  assert.deepEqual(await Promise.all(commands), [true,true,true,true,true])
})

test('the old worker exit and output cannot cancel or answer a replacement worker request', async () => {
  const f = fixture()
  const timedOut = f.bridge.getTimeline('firefox.exe')
  const oldLegacy = f.bridge.getJriverStatus()
  const oldChild = f.children[0]
  await f.tick(2500)
  assert.equal(await timedOut, null)
  assert.equal(await oldLegacy, null)
  assert.equal(oldChild.killed, true)
  const fresh = f.bridge.getCurrentSession()
  const currentChild = f.children[1]
  oldChild.emit('exit', 1, null)
  oldChild.lines.emit('line', JSON.stringify({requestId:currentChild.requests[0].requestId,ok:true,id:'wrong',isPlaying:false}))
  let resolved = false
  fresh.then(() => { resolved = true })
  await flush()
  assert.equal(resolved, false)
  currentChild.respond(0, {id:'MediaMonkey.exe',isPlaying:true})
  assert.deepEqual(await fresh, {id:'MediaMonkey.exe',isPlaying:true})
  assert.equal(f.timers.size, 0)
  assert.match(f.logs.find(line => line.includes('Recycling')), /timeline timed out \(2500ms\)/)
})

test('stop resolves pending requests and blocks late polls until an explicit restart', async () => {
  const f = fixture()
  const pending = f.bridge.getCurrentSession()
  const duplicate = f.bridge.getCurrentSession()
  f.bridge.stop()
  assert.equal(await pending, null)
  assert.equal(await duplicate, null)
  assert.equal(f.children[0].killed, true)
  assert.equal(f.timers.size, 0)
  assert.equal(await f.bridge.getCurrentSession(), null)
  assert.equal(await f.bridge.getActiveAudioPlayer(), null)
  assert.equal(await f.bridge.command('play', 'firefox.exe'), false)
  assert.equal(f.children.length, 1)
  f.bridge.initialize()
  const fresh = f.bridge.getCurrentSession()
  f.children[0].emit('exit', 0, null)
  f.children[1].respond(0, {id:'firefox.exe',isPlaying:true})
  assert.equal((await fresh).id, 'firefox.exe')
})

test('a late poll resumed by stop cannot lazily respawn the retired bridge', async () => {
  const f = fixture()
  // MediaStore continues from an awaited discovery read during STOP. Its
  // subsequent current/audio-session probes must remain inert in this cycle.
  const poll = (async () => {
    await f.bridge.getRunningLegacyPlayers()
    await f.bridge.getCurrentSession()
    await f.bridge.getActiveAudioPlayer()
  })()
  assert.equal(f.children[0].requests.length, 1)
  f.bridge.stop()
  await poll
  assert.equal(f.children.length, 1)
  assert.equal(f.children[0].requests.length, 1)
  assert.equal(f.children[0].killed, true)
  assert.equal(f.timers.size, 0)
})

test('explicit restart cannot share a stopped-cycle read still completing its microtask', async () => {
  const f = fixture()
  f.bridge.stop()
  const stale = f.bridge.getCurrentSession()
  f.bridge.initialize()
  const fresh = f.bridge.getCurrentSession()
  assert.equal(f.children.length, 1)
  assert.equal(f.children[0].requests.length, 1)
  f.children[0].respond(0, {id:'firefox.exe',isPlaying:true})
  assert.equal(await stale, null)
  assert.deepEqual(await fresh, {id:'firefox.exe',isPlaying:true})
})

test('the real MediaStore cannot respawn its bridge when STOP interrupts a discovery poll', async () => {
  const f = fixture()
  const mediaSource = readFileSync(new URL('../server/mediaStore.ts', import.meta.url), 'utf8')
  const mediaCode = require('esbuild').transformSync(mediaSource, { loader: 'ts', format: 'cjs', target: 'node18' }).code
  const unexpectedOsCall = () => { throw new Error('A lifecycle test attempted a real OS operation') }
  const boundaries = {
    '@deskthing/server': { DeskThing: { sendSong() {} } },
    '@deskthing/types': require('@deskthing/types'),
    './nowplayingWrapper': { NowPlaying: class { unsubscribe() { return Promise.resolve() } } },
    './imageUtils': { saveImage: async (value) => value, saveLocalArtwork: async () => undefined, clearLocalArtworkCache() {} },
    'node:crypto': require('node:crypto'),
    'node:child_process': { spawn: unexpectedOsCall },
    loudness: { getVolume: async () => 75, setVolume: unexpectedOsCall, setMuted: unexpectedOsCall },
    './vlcHttp': { VlcHttpClient: class { async getStatus() { return null } } },
    './mpcWeb': { MpcWebClient: class { async getStatus() { return null } } },
    './windowsMediaBridge': { WindowsMediaBridge: f.BridgeClass },
    './windowsVolumeBridge': { WindowsVolumeBridge: class { stop() {} } }
  }
  const module = { exports: {} }
  new Function('require', 'module', 'exports', mediaCode)(
    (id) => { assert.ok(id in boundaries, `Unexpected dependency: ${id}`); return boundaries[id] },
    module, module.exports
  )
  const store = new module.exports.MediaStore()
  store.isSubscribed = true
  const poll = store.refreshFallbackPlayer()
  assert.equal(f.children[0].requests[0].command, 'running_players')
  store.stop()
  await poll
  assert.equal(f.children.length, 1)
  assert.equal(f.children[0].requests.length, 1)
  assert.equal(f.children[0].killed, true)
  assert.equal(f.timers.size, 0)
})

test('preserves normal and legacy request timeouts without slowing media polling', async () => {
  const normal = fixture()
  const normalResult = normal.bridge.getCurrentSession()
  await normal.tick(2499)
  assert.equal(normal.children[0].killed, false)
  await normal.tick(1)
  assert.equal(await normalResult, null)
  assert.equal(normal.children[0].killed, true)
  for (const method of ['getJriverStatus','getWmpStatus']) {
    const legacy = fixture()
    const result = legacy.bridge[method]()
    await legacy.tick(14999)
    assert.equal(legacy.children[0].killed, false)
    await legacy.tick(1)
    assert.equal(await result, null)
    assert.equal(legacy.children[0].killed, true)
  }
})

test('process errors settle only their own requests and permit a fresh probe', async () => {
  const f = fixture()
  const failed = f.bridge.getCurrentSession()
  f.children[0].emit('error', new Error('process unavailable'))
  assert.equal(await failed, null)
  const fresh = f.bridge.getCurrentSession()
  f.children[0].emit('exit', 1, null)
  f.children[1].respond(0, {id:'firefox.exe',isPlaying:false})
  assert.deepEqual(await fresh, {id:'firefox.exe',isPlaying:false})
})

test('a broken input pipe settles requests without retaining a failed worker', async () => {
  const f = fixture()
  f.bridge.initialize()
  f.children[0].throwOnWrite = true
  assert.equal(await f.bridge.getCurrentSession(), null)
  assert.equal(f.children[0].killed, true)
  assert.equal(f.timers.size, 0)
  const fresh = f.bridge.getCurrentSession()
  f.children[1].respond(0, {id:'firefox.exe',isPlaying:true})
  assert.equal((await fresh).id, 'firefox.exe')
})

test('the WMP seek passes the position to the player as a plain double', () => {
  // A real Windows Media Player refused 77.408 s with InvalidCastException and
  // accepted only whole seconds, so fast-forward from a reported position failed.
  const script = readFileSync(new URL('../server/windowsMediaBridge.ps1', import.meta.url), 'utf8')
  const seek = script.split(/\r?\n/).filter(line => /'seek'\s*\{\s*\$controls\.currentPosition/.test(line))
  assert.equal(seek.length, 1)
  assert.match(seek[0], /currentPosition = \[double\]\(/)
})

test('a MediaMonkey that stops answering is checked less and less often, then normally again', async () => {
  const f = fixture()
  const timeOut = async () => {
    const result = f.bridge.getMediaMonkeyStatus()
    await f.tick(2500)
    assert.equal(await result, null)
  }
  await timeOut()
  await timeOut()
  assert.equal(f.children.length, 2)
  assert.match(f.logs.at(-1), /next check in 30 s/)

  // While paused, no request reaches a worker and no new PowerShell starts.
  assert.equal(await f.bridge.getMediaMonkeyStatus(), null)
  assert.equal(f.children.length, 2)
  await f.tick(30_000)

  await timeOut()
  await timeOut()
  assert.match(f.logs.at(-1), /next check in 60 s/)
  await f.tick(60_000)

  // Other players are not held back by the pause.
  const wmp = f.bridge.getWmpStatus()
  const child = f.children.at(-1)
  child.respond(child.requests.length - 1, { id: 'a', title: 'A', durationMs: 1, positionMs: 0, isPlaying: true })
  assert.equal((await wmp).title, 'A')

  const answered = f.bridge.getMediaMonkeyStatus()
  child.respond(child.requests.length - 1, { id: 'b', title: 'B', durationMs: 1, positionMs: 0, isPlaying: true })
  assert.equal((await answered).title, 'B')
  await timeOut()
  await timeOut()
  assert.match(f.logs.at(-1), /next check in 30 s/)
})

test('one MediaMonkey timeout shared by two callers counts once', async () => {
  const f = fixture()
  const first = f.bridge.getMediaMonkeyStatus()
  const second = f.bridge.getMediaMonkeyStatus()
  await f.tick(2500)
  assert.deepEqual(await Promise.all([first, second]), [null, null])
  assert.equal(f.logs.some(line => /next check/.test(line)), false)
})

test('closing MediaMonkey ends its pause, so a reopened MediaMonkey is seen at once', async () => {
  const f = fixture()
  for (let i = 0; i < 2; i++) {
    const result = f.bridge.getMediaMonkeyStatus()
    await f.tick(2500)
    await result
  }
  assert.match(f.logs.at(-1), /next check in 30 s/)
  const running = f.bridge.getRunningLegacyPlayers()
  const child = f.children.at(-1)
  child.respond(child.requests.length - 1, { players: ['wmp'] })
  assert.deepEqual(await running, ['wmp'])
  const status = f.bridge.getMediaMonkeyStatus()
  child.respond(child.requests.length - 1, { id: 'b', title: 'B', durationMs: 1, positionMs: 0, isPlaying: true })
  assert.equal((await status).title, 'B')
})
