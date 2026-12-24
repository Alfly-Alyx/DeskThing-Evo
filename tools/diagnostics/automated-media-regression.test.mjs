import { execFile } from 'node:child_process'
import { mkdtemp, readdir, readFile, rmdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import assert from 'node:assert/strict'
import test from 'node:test'
import vm from 'node:vm'
import { SeekPropagationTracker, runSeekPhases } from './automated-media-regression-evidence.mjs'

const script = fileURLToPath(new URL('./automated-media-regression.mjs', import.meta.url))
const run = promisify(execFile)
const source = await readFile(script, 'utf8')
const sourceBlock = (begin, end) => source.slice(source.indexOf(begin), source.indexOf(end, source.indexOf(begin)))
const inertTracker = { observeStatus() {}, caseOutcome() {} }

test('dry-run describes the plan without creating reports or connecting to Windows', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'deskthing-media-plan-'))
  try {
    for (const args of [['--dry-run'], ['--run', '--dry-run'], ['--help']]) {
      const { stdout } = await run(process.execPath, [script, ...args, `--outputDirectory=${join(directory, 'must-not-exist')}`], { timeout: 5000 })
      const plan = JSON.parse(stdout)
      assert.equal(plan.script, 'automated-media-regression')
      assert.equal(plan.defaults.switchLimitMs, 2500)
    }
    assert.deepEqual(await readdir(directory), [])
  } finally {
    await rmdir(directory)
  }
})

test('strict case filter selects only named cases and exposes the complete catalog without I/O', async () => {
  const { stdout } = await run(process.execPath, [script, '--dry-run', '--only=jriver:progress,youtube:artwork,transition:wmp:mediamonkey'], { timeout: 5000 })
  const plan = JSON.parse(stdout)
  assert.deepEqual(plan.selectedCaseIds, ['jriver:progress', 'youtube:artwork', 'transition:wmp:mediamonkey'])
  assert.equal(plan.availableCaseIds.length, 28)
  assert.equal(new Set(plan.availableCaseIds).size, 28)
})

for (const [name, args, message] of [
  ['run=false cannot accidentally enable transport', ['--run=false'], /Invalid option: --run/],
  ['mixed discovery and run is rejected', ['--run', '--discover'], /Choose --run or --discover/],
  ['unknown flag is rejected', ['--runn'], /Invalid option: --runn/],
  ['non-finite timeout cannot disable bounds', ['--max-ms=NaN'], /--max-ms must be between/],
  ['out of range switch limit is rejected', ['--switch-ms=0'], /--switch-ms must be between/],
  ['missing parameter value is rejected', ['--output'], /Invalid option: --output/],
  ['empty explicit YouTube target is rejected', ['--youtube-session='], /Invalid option: --youtube-session/],
  ['unknown artwork player is rejected', ['--require-artwork=browser'], /Unknown artwork player: browser/],
  ['unknown case is rejected before discovery', ['--only=youtube:wat'], /Unknown case identifier/],
  ['self transition is rejected', ['--only=transition:wmp:wmp'], /Unknown case identifier/],
  ['empty case list member is rejected', ['--only=jriver:progress,'], /Unknown case identifier/],
  ['duplicate case is rejected', ['--only=youtube:seek,youtube:seek'], /Duplicate case identifier/],
  ['filter cannot be supplied without a value', ['--only'], /Invalid option: --only/]
]) {
  test(name, async () => {
    await assert.rejects(run(process.execPath, [script, ...args], { timeout: 5000 }), error => error.code === 1 && message.test(error.stderr))
  })
}

test('every OS status read preserves its result, timing, request and case context', async () => {
  const report = { statusReads: [] }
  const replies = [{ ok: true, positionMs: 102000, isPlaying: false }, { ok: false, error: 'unavailable' }]
  const context = vm.createContext({ report, seekTracker: inertTracker, activeCase: { id: 'jriver:progress' }, bridge: { request: async () => replies.shift() }, log() {}, Date })
  vm.runInContext(sourceBlock('async function observeOs(', 'function matchPlayer('), context)
  assert.equal((await context.status({ kind: 'jriver' }, 'pause-proof')).positionMs, 102000)
  assert.equal(await context.status({ kind: 'jriver' }), null)
  assert.equal(report.statusReads.length, 2)
  assert.equal(report.statusReads[0].request.command, 'jriver_status')
  assert.equal(report.statusReads[0].caseId, 'jriver:progress')
  assert.equal(report.statusReads[0].context, 'pause-proof')
  assert.equal(report.statusReads[1].response.error, 'unavailable')
  for (const read of report.statusReads) {
    assert.ok(read.finishedAt >= read.beganAt)
    assert.equal(read.elapsedMs, read.finishedAt - read.beganAt)
  }
})

test('rejected OS probes retain an explicit timed failure', async () => {
  const report = { statusReads: [] }
  const context = vm.createContext({ report, seekTracker: inertTracker, activeCase: null, bridge: { request: async () => { throw new Error('probe failed') } }, log() {}, Date })
  vm.runInContext(sourceBlock('async function observeOs(', 'function matchPlayer('), context)
  await assert.rejects(context.status({ kind: 'youtube', session: { id: 'firefox.exe' } }), /probe failed/)
  assert.equal(report.statusReads[0].request.id, 'firefox.exe')
  assert.equal(report.statusReads[0].response.ok, false)
  assert.equal(report.statusReads[0].response.error, 'probe failed')
  assert.ok(report.statusReads[0].finishedAt >= report.statusReads[0].beganAt)
})

test('failed cases retain observations collected before the assertion and cleanup', async () => {
  const report = { cases: [], statusReads: [], frames: [] }
  let paused = 0
  const frame = { device_id: 'fallback:jriver:local', is_playing: false }
  const context = vm.createContext({
    report, seekTracker: inertTracker, selectedCaseIds: new Set(['jriver:progress']), activeCase: null,
    checkAbort() {}, log() {}, checkpoint: async () => {}, ensureMuted: async () => {},
    pauseAll: async () => { paused++; report.statusReads.push({ cleanup: true }) },
    latestPhysical: () => frame, observer: { screenshot: async () => 'failure.png' }, Date
  })
  vm.runInContext(sourceBlock('class SkippedCase ', 'const normalizeMediaText'), context)
  await context.caseOf('jriver:progress', 'JRiver progress', async details => {
    details.paused = { positionMs: 101000, isPlaying: false }
    details.stillPaused = { positionMs: 102000, isPlaying: false }
    report.statusReads.push({ beforeFailure: true })
    throw new Error('Paused position continued advancing')
  })
  const item = report.cases[0]
  assert.equal(item.status, 'fail')
  assert.equal(item.details.paused.positionMs, 101000)
  assert.equal(item.details.stillPaused.positionMs, 102000)
  assert.equal(item.evidence.lastStatusReadBeforeCleanup, 0)
  assert.equal(item.evidence.lastStatusRead, 1)
  assert.equal(item.evidence.lastPhysicalBeforeCleanup, frame)
  assert.equal(paused, 1)
})

const seekFixture = (targetMs = 232284) => {
  const entries = []
  const tracker = new SeekPropagationTracker(entries, { limitMs: 2500 })
  const entry = tracker.begin({ caseId: 'youtube:seek', sessionId: 'firefox.exe', targetMs, commandBeganAt: 1000, title: 'Video', artist: 'Channel' })
  tracker.commandResult(entry, { at: 1000, finishedAt: 1008, response: { ok: true } })
  const read = (time, positionMs, durationMs = 1161421, extra = {}) => ({ id: time, caseId: 'later-scenario', beganAt: time - 2, finishedAt: time, request: { command: 'timeline', id: 'firefox.exe' }, response: { ok: true, positionMs, durationMs, isPlaying: true }, ...extra })
  const frame = (time, positionMs, extra = {}) => ({ origin: 'physical-deskthing', receivedAt: time, device_id: 'firefox.exe', track_progress: positionMs, track_duration: 1161421, track_name: 'Video', artist: 'Channel', is_playing: true, ...extra })
  return { tracker, entry, entries, read, frame }
}

test('passive seek diagnosis retains the failed OS scenario after a later planned resume publishes its target', () => {
  const { tracker, entry, read, frame } = seekFixture()
  tracker.observeStatus(read(1009, 1))
  tracker.observeStatus(read(1200, 0, 0))
  tracker.observeStatus(read(4900, 0, 0))
  tracker.caseOutcome('youtube:seek', 'fail', 'Paused seek was not confirmed within 4000 ms', 5000)
  tracker.observeStatus(read(5282, 0, 0))
  tracker.observeStatus(read(7306, 232284))
  tracker.observeFrame(frame(7901, 232284))
  assert.equal(entry.outcome, 'propagated-within-limit')
  assert.equal(entry.observedPropagationMs, 595)
  assert.equal(entry.osConfirmationDelayMs, 6306)
  assert.equal(entry.unavailableTimelineSamples, 3)
  assert.equal(entry.osConfirmation.caseId, 'later-scenario')
  assert.equal(entry.osConfirmation.isPlaying, true)
  assert.equal(entry.originalScenario.status, 'fail')
  assert.match(entry.originalScenario.error, /4000/)
})

test('zero duration never confirms a seek, including a legitimate target of zero', () => {
  const { tracker, entry, read } = seekFixture(0)
  tracker.observeStatus(read(1200, 0, 0))
  assert.equal(entry.osConfirmation, undefined)
  tracker.observeStatus(read(1500, 0))
  assert.equal(entry.osConfirmation.positionMs, 0)
  assert.equal(entry.outcome, 'awaiting-physical-position')
})

test('seek propagation requires the exact OS session and physical device after the command', () => {
  const { tracker, entry, read, frame } = seekFixture()
  tracker.observeStatus(read(999, 232284))
  tracker.observeStatus(read(1200, 232284, 1161421, { request: { command: 'timeline', id: 'another-firefox.exe' } }))
  assert.equal(entry.osConfirmation, undefined)
  tracker.observeStatus(read(1400, 232284))
  tracker.observeFrame(frame(999, 232284))
  tracker.observeFrame(frame(1500, 232284, { origin: 'diagnostic-client' }))
  tracker.observeFrame(frame(1600, 232284, { device_id: 'another-firefox.exe' }))
  assert.equal(entry.physicalConfirmation, undefined)
  tracker.observeFrame(frame(1800, 232284))
  assert.equal(entry.observedPropagationMs, 400)
})

test('subsequent OS samples cannot reset the physical deadline or hide a late position', () => {
  const { tracker, entry, read, frame } = seekFixture()
  tracker.observeStatus(read(2000, 232284))
  tracker.observeStatus(read(4000, 232284))
  tracker.observeFrame(frame(4501, 232284))
  assert.equal(entry.physicalDeadlineAt, 4500)
  assert.equal(entry.observedPropagationMs, 2501)
  assert.equal(entry.outcome, 'propagated-after-limit')
})

test('a changed media title cannot be used to confirm an earlier pending seek', () => {
  const { tracker, entry, read, frame } = seekFixture()
  tracker.observeFrame(frame(1300, 0, { track_name: 'Different video' }))
  tracker.observeStatus(read(1600, 232284))
  tracker.observeFrame(frame(1800, 232284))
  assert.equal(entry.outcome, 'media-changed-before-confirmation')
  assert.equal(entry.osConfirmation, undefined)
})

test('a later seek replaces the pending attribution even when it requests the same position', () => {
  const { tracker, entry, read, frame } = seekFixture()
  tracker.otherSeek({ sessionId: 'firefox.exe', targetMs: 232284, at: 3000 })
  tracker.observeStatus(read(3200, 232284))
  tracker.observeFrame(frame(3300, 232284))
  assert.equal(entry.outcome, 'superseded-by-another-seek')
  assert.equal(entry.osConfirmation, undefined)
})

test('a matching physical position arriving before the OS sample is retained with explicit ordering', () => {
  const { tracker, entry, read, frame } = seekFixture()
  tracker.observeFrame(frame(1800, 232284))
  tracker.observeStatus(read(2000, 232284))
  assert.equal(entry.physicalPrecededOsObservation, true)
  assert.equal(entry.observedPropagationMs, 0)
  assert.equal(entry.physicalConfirmation.receivedAt, 1800)
})

test('ending observation reports unavailable OS and physical evidence without manufacturing success', () => {
  const first = seekFixture()
  first.tracker.finish(10000)
  assert.equal(first.entry.outcome, 'os-position-not-observed')
  const second = seekFixture()
  second.tracker.observeStatus(second.read(2000, 232284))
  second.tracker.finish(10000)
  assert.equal(second.entry.outcome, 'physical-position-not-confirmed-within-limit')
  const third = seekFixture()
  third.tracker.observeStatus(third.read(2000, 232284))
  third.tracker.finish(3000)
  assert.equal(third.entry.outcome, 'observation-ended-before-physical-deadline')
})

test('an unaccepted seek cannot later acquire successful propagation evidence', () => {
  const { tracker, entry, read, frame } = seekFixture()
  tracker.commandResult(entry, { at: 1000, finishedAt: 1008, response: { ok: false } })
  tracker.observeStatus(read(1500, 232284))
  tracker.observeFrame(frame(1600, 232284))
  assert.equal(entry.outcome, 'command-not-accepted')
  assert.equal(entry.osConfirmation, undefined)
})

test('the real native command path replaces an earlier seek attribution for the selected session', async () => {
  const { tracker, entry } = seekFixture()
  const report = { commands: [] }
  const sent = []
  let muteChecks = 0
  const context = vm.createContext({
    report, seekTracker: tracker, activeCase: { id: 'youtube:native' },
    randomUUID: () => 'unit-test', checkAbort() {}, ensureMuted: async () => { muteChecks++ },
    latestPhysical: () => ({ device_id: 'firefox.exe' }),
    WebSocket: { OPEN: 1 }, Date: { now: () => 3000 }
  })
  vm.runInContext(sourceBlock('class DeskThingCommands {', 'let observer = null'), context)
  const client = vm.runInContext('new DeskThingCommands()', context)
  client.socket = { readyState: 1, send: message => sent.push(JSON.parse(message)) }
  await client.command('seek', 348426, { session: { id: 'firefox.exe' } })
  assert.equal(muteChecks, 1)
  assert.deepEqual(sent, [{ app: 'music', type: 'set', request: 'seek', payload: 348426 }])
  assert.equal(entry.outcome, 'superseded-by-another-seek')
  assert.deepEqual(entry.superseded, { at: 3000, targetMs: 348426, via: 'deskthing-native-socket' })
  assert.equal(report.commands[0].targetDeviceId, 'firefox.exe')
})

test('a native seek for another known session does not replace the YouTube diagnostic', async () => {
  const { tracker, entry } = seekFixture()
  const context = vm.createContext({
    report: { commands: [] }, seekTracker: tracker, activeCase: { id: 'mediamonkey:native' },
    randomUUID: () => 'unit-test', checkAbort() {}, ensureMuted: async () => {},
    latestPhysical: () => ({ device_id: 'firefox.exe' }),
    WebSocket: { OPEN: 1 }, Date: { now: () => 3000 }
  })
  vm.runInContext(sourceBlock('class DeskThingCommands {', 'let observer = null'), context)
  const client = vm.runInContext('new DeskThingCommands()', context)
  client.socket = { readyState: 1, send() {} }
  await client.command('seek', 348426, { session: { id: 'MediaMonkey.exe' } })
  assert.equal(entry.outcome, 'awaiting-os-position')
})

test('failed paused seek retains its evidence, runs the originally planned playing phase once, and still fails globally', async () => {
  const results = {}
  const actions = []
  await assert.rejects(runSeekPhases([
    ['paused', async details => {
      actions.push('paused-seek')
      details.physical = { track_progress: 510 }
      details.lastOs = { durationMs: 0, positionMs: 0 }
      throw new Error('Paused seek was not confirmed within 4000 ms')
    }],
    ['playing', async details => {
      actions.push('planned-play', 'playing-seek', 'planned-pause')
      details.osApplied = { durationMs: 1161421, positionMs: 464568 }
      details.physicalApplied = { track_progress: 464568 }
    }]
  ], results), /paused: Paused seek was not confirmed within 4000 ms/)
  assert.deepEqual(actions, ['paused-seek', 'planned-play', 'playing-seek', 'planned-pause'])
  assert.equal(results.paused.status, 'fail')
  assert.equal(results.paused.details.lastOs.durationMs, 0)
  assert.equal(results.playing.status, 'pass')
  assert.equal(results.playing.details.physicalApplied.track_progress, 464568)
})

test('both failing seek phases keep their own errors and evidence', async () => {
  const results = {}
  await assert.rejects(runSeekPhases([
    ['paused', async details => { details.targetMs = 232284; throw new Error('paused timeout') }],
    ['playing', async details => { details.targetMs = 464568; throw new Error('playing timeout') }]
  ], results), /paused: paused timeout; playing: playing timeout/)
  assert.equal(results.paused.status, 'fail')
  assert.equal(results.playing.status, 'fail')
  assert.equal(results.playing.details.targetMs, 464568)
})

test('two successful seek phases run in order with separate timing and no retries', async () => {
  const results = {}
  const actions = []
  let now = 100
  await runSeekPhases([
    ['paused', async () => { actions.push('paused'); now += 1000 }],
    ['playing', async () => { actions.push('playing'); now += 1500 }]
  ], results, () => now)
  assert.deepEqual(actions, ['paused', 'playing'])
  assert.equal(results.paused.status, 'pass')
  assert.equal(results.paused.elapsedMs, 1000)
  assert.equal(results.playing.status, 'pass')
  assert.equal(results.playing.elapsedMs, 1500)
})

for (const [label, durationMs, canSeek, expectedStatus, expectedReason] of [
  ['missing Windows duration', 0, true, 'skipped', /positive finite duration/],
  ['short media', 10000, true, 'skipped', /too short/],
  ['unsupported seek', 120000, false, 'skipped', /No supported seek/],
  ['confirmed seek', 120000, true, 'pass', null]
]) {
  test(`native play/pause reports seek coverage explicitly: ${label}`, async () => {
    const details = {}
    const commands = []
    const state = { durationMs, positionMs: 1000, isPlaying: false }
    const context = vm.createContext({
      caseOf: async (id, _name, body) => { if (id === 'youtube:native') Object.assign(details, await body(details)) },
      skip() {}, observer: { albumcover: null }, report: { observer: {} },
      pauseAll: async () => { state.isPlaying = false },
      osCommand: async (_player, action) => { state.isPlaying = action === 'play' },
      waitOwner: async () => ({ result: {} }),
      status: async () => ({ ...state }),
      waitUntil: async (check, _timeout, label) => {
        const result = await check()
        assert.ok(result, label)
        return { result }
      },
      commandClient: { command: async (action, value) => {
        commands.push(action)
        if (action === 'pause') state.isPlaying = false
        if (action === 'play') state.isPlaying = true
        if (action === 'seek') state.positionMs = value
      } }, Date
    })
    vm.runInContext(sourceBlock('async function testPlayer(', 'async function cleanup('), context)
    await context.testPlayer({ kind: 'youtube', canSeek })
    assert.equal(details.seekStatus, expectedStatus)
    if (expectedReason) {
      assert.match(details.seekReason, expectedReason)
      assert.equal(details.seekTarget, null)
      assert.deepEqual(commands, ['pause', 'play', 'pause'])
    } else {
      assert.equal(details.seekApplied.positionMs, details.seekTarget)
      assert.deepEqual(commands, ['pause', 'play', 'seek', 'pause'])
    }
  })
}

test('ownership failure distinguishes confirmed OS playback from an unchanged physical frame', async () => {
  const report = { ownershipWaits: [] }
  const frame = { device_id: 'firefox.exe', is_playing: false }
  const context = vm.createContext({
    report, activeCase: { id: 'youtube:artwork' }, switchLimitMs: 2500, Date,
    latestPhysical: () => frame, status: async () => ({ ok: true, isPlaying: true }),
    observeOs: async () => ({ ok: true, id: 'firefox.exe', isPlaying: true }),
    waitUntil: async () => { throw new Error('Physical owner was not confirmed') },
    delay: async () => {}, log() {}
  })
  vm.runInContext(sourceBlock('async function waitOwner(', 'async function osCommand('), context)
  await assert.rejects(context.waitOwner({ kind: 'youtube' }, true, Date.now()), /Physical owner/)
  const evidence = report.ownershipWaits[0]
  assert.equal(evidence.status, 'fail')
  assert.equal(evidence.lastObservedOsMatches, true)
  assert.equal(evidence.physical, frame)
  assert.equal(evidence.observations[0].current.id, 'firefox.exe')
})

function initialAlignmentFixture({ startAt = 1000, correctAt = 1150, sampleReadMs = 0 } = {}) {
  let now = startAt
  const evidence = {}
  const state = { ok: true, isPlaying: true, durationMs: 1161421, positionMs: 2 }
  const context = vm.createContext({
    switchLimitMs: 2500, Date: { now: () => now }, checkAbort() {},
    status: async () => ({ ...state }),
    latestPhysical: () => ({ receivedAt: now, device_id: 'firefox.exe', is_playing: true, track_duration: state.durationMs, track_progress: now >= correctAt ? 2 : 348426 }),
    observer: { bar: async () => { now += sampleReadMs; return { barWidth: 800, fillWidth: now >= correctAt ? 0 : 240 } } },
    matchPlayer: (_player, frame) => frame?.device_id === 'firefox.exe',
    delay: async ms => { now += ms }
  })
  vm.runInContext(sourceBlock('async function waitProgressBaseline(', 'async function osCommand('), context)
  return { evidence, run: () => context.waitProgressBaseline({ kind: 'youtube' }, 0, evidence), now: () => now }
}

test('initial progress baseline waits for the old 30 percent position to realign within the original Play deadline', async () => {
  const f = initialAlignmentFixture()
  const baseline = await f.run()
  assert.equal(f.evidence.deadlineAt, 2500)
  assert.equal(f.evidence.samples[0].physical.track_progress, 348426)
  assert.equal(f.evidence.samples[0].bar.fillWidth, 240)
  assert.equal(f.evidence.samples[0].aligned, false)
  assert.equal(baseline.physical.track_progress, 2)
  assert.equal(baseline.bar.fillWidth, 0)
  assert.equal(f.evidence.alignmentMs, 1150)
  assert.equal(f.evidence.status, 'aligned')
})

test('a correction after the original Play deadline is an explicit alignment failure, without a fresh timeout', async () => {
  const f = initialAlignmentFixture({ startAt: 1800, correctAt: 2600 })
  await assert.rejects(f.run(), /original 2500 ms Play deadline/)
  assert.equal(f.now(), 2500)
  assert.equal(f.evidence.deadlineAt, 2500)
  assert.equal(f.evidence.status, 'fail')
  assert.equal(f.evidence.samples.some(sample => sample.aligned), false)
})

test('even an aligned sample is rejected if its observation only completes after the deadline', async () => {
  const f = initialAlignmentFixture({ startAt: 2400, correctAt: 2300, sampleReadMs: 200 })
  await assert.rejects(f.run(), /original 2500 ms Play deadline/)
  assert.equal(f.evidence.samples[0].aligned, true)
  assert.equal(f.evidence.samples[0].observedAt, 2600)
  assert.equal(f.evidence.status, 'fail')
})

test('a genuinely frozen physical bar still fails after the baseline is aligned', async () => {
  let now = 1000
  const details = {}
  const context = vm.createContext({
    switchLimitMs: 2500, Date: { now: () => now }, checkAbort() {},
    caseOf: async (id, _name, body) => { if (id === 'youtube:progress') await body(details) },
    pauseAll: async () => {}, osCommand: async () => {},
    waitOwner: async () => ({ elapsedMs: 0 }),
    waitUntil: async check => ({ result: await check() }),
    status: async () => ({ ok: true, durationMs: 1161421, positionMs: 0, isPlaying: true }),
    latestPhysical: () => ({ receivedAt: now, device_id: 'firefox.exe', is_playing: true, track_duration: 1161421, track_progress: now - 1000 }),
    observer: { bar: async () => ({ barWidth: 800, fillWidth: 0 }) },
    matchPlayer: (_player, frame) => frame?.device_id === 'firefox.exe',
    verifyMutedThroughout: async ms => { now += ms }, delay: async ms => { now += ms }
  })
  vm.runInContext(sourceBlock('async function waitProgressBaseline(', 'async function osCommand('), context)
  vm.runInContext(sourceBlock('async function testPlayer(', 'async function cleanup('), context)
  await assert.rejects(context.testPlayer({ kind: 'youtube' }), /Physical DeskThing progress bar did not advance/)
  assert.equal(details.initialAlignment.status, 'aligned')
  assert.equal(details.afterObservedAt - details.beforeObservedAt, 1800)
  assert.equal(details.barBefore.fillWidth, 0)
  assert.equal(details.barAfter.fillWidth, 0)
})

function cleanupFixture({ youtubeDuration = 0, rejectYoutubeSeek = false } = {}) {
  const report = { cleanup: {}, cases: [], errors: [], initial: { volume: { volume: 50, muted: false }, unverifiedExistingPlayers: [] } }
  const commands = []
  const closed = []
  let muted = true
  let pauses = 0
  const players = [
    { kind: 'youtube', canSeek: true, session: { id: 'firefox.exe' }, initial: { title: 'Existing YouTube video', artist: 'Existing channel', positionMs: 0 } },
    { kind: 'mediamonkey', canSeek: true, initial: { id: 'mm-song', positionMs: 48000 } },
    { kind: 'wmp', canSeek: true, initial: { id: 'wmp-song', positionMs: 86000 } }
  ]
  const states = {
    youtube: { ok: true, durationMs: youtubeDuration, positionMs: 0, isPlaying: false },
    mediamonkey: { ok: true, id: 'mm-song', durationMs: 420000, positionMs: 110000, isPlaying: false },
    wmp: { ok: true, id: 'wmp-song', durationMs: 220000, positionMs: 120000, isPlaying: false }
  }
  const context = vm.createContext({
    cleanupStarted: false, mutedByHarness: true, report, players, Date,
    ensureMuted: async () => { muted = true; return { volume: 50, muted } },
    pauseAll: async () => { pauses++; for (const state of Object.values(states)) state.isPlaying = false },
    discoverWindowsSessions: async () => [{ id: 'firefox.exe', title: 'Existing YouTube video', artist: 'Existing channel', isPlaying: false }],
    status: async player => ({ ...states[player.kind] }),
    osCommand: async (player, action, positionMs) => {
      commands.push({ player: player.kind, action, positionMs })
      if (player.kind === 'youtube' && rejectYoutubeSeek) throw new Error('Windows refused the restoration seek')
      states[player.kind].positionMs = positionMs
      return { response: { ok: true } }
    },
    waitUntil: async (check, timeout, label) => {
      assert.equal(timeout, 4000)
      for (let attempt = 0; attempt < 3; attempt++) {
        const result = await check()
        if (result) return { result }
      }
      throw new Error(`Timed out: ${label}`)
    },
    readVolume: async () => ({ volume: 50, muted }), volumePath: 'mock-volume',
    runFile: async (_path, args) => { assert.deepEqual(Array.from(args), ['unmute']); commands.push({ action: 'unmute' }); muted = false },
    commandClient: { close: async () => { closed.push('client') } },
    observer: { close: () => { closed.push('observer') } },
    bridge: { close: async () => { closed.push('bridge') } },
    seekTracker: { finish() {} }, checkpoint: async () => {}, log() {}, outputPath: 'mock-report.json'
  })
  vm.runInContext(sourceBlock('async function cleanup()', '\ntry {'), context)
  return { report, commands, closed, run: () => context.cleanup(), pauses: () => pauses }
}

test('cleanup cannot confirm a zero-position YouTube restoration from Windows 0/0, and still restores other players', async () => {
  const f = cleanupFixture()
  await f.run()
  const [youtube, mediamonkey, wmp] = f.report.cleanup.positions
  assert.equal(youtube.restored, false)
  assert.equal(youtube.seekAccepted, true)
  assert.equal(youtube.lastObservedOs.durationMs, 0)
  assert.match(youtube.reason, /positive finite duration/)
  assert.equal(mediamonkey.restored, true)
  assert.equal(wmp.restored, true)
  assert.equal(f.pauses(), 2)
  assert.equal(f.report.cleanup.allPlayersPaused, true)
  assert.match(f.report.cleanup.error, /youtube/)
  assert.equal(f.report.cleanup.muteKeptForSafety, true)
  assert.equal(f.report.cleanup.finalVolume.muted, true)
  assert.equal(f.report.cleanup.initialMuteRestored, false)
  assert.equal(f.commands.some(command => command.action === 'unmute'), false)
  assert.deepEqual(f.closed, ['client', 'observer', 'bridge'])
  // The executable's existing exit check must keep cleanup failures fatal.
  assert.match(source, /report\.cases\.some\(item => item\.status === 'fail'\) \|\| report\.cleanup\.error\) process\.exitCode = 1/)
})

test('cleanup confirms a zero target when YouTube supplies a valid timeline before restoring the original mute state', async () => {
  const f = cleanupFixture({ youtubeDuration: 1161421 })
  await f.run()
  assert.equal(f.report.cleanup.positions.length, 3)
  assert.equal(f.report.cleanup.positions.every(item => item.restored && item.seekAccepted), true)
  assert.equal(f.report.cleanup.positions[0].lastObservedOs.durationMs, 1161421)
  assert.equal(f.report.cleanup.error, undefined)
  assert.equal(f.pauses(), 2)
  assert.equal(f.commands.at(-1).action, 'unmute')
  assert.equal(f.report.cleanup.initialMuteRestored, true)
})

test('a rejected YouTube restoration seek does not abandon MediaMonkey, WMP or the final pause', async () => {
  const f = cleanupFixture({ rejectYoutubeSeek: true })
  await f.run()
  const [youtube, mediamonkey, wmp] = f.report.cleanup.positions
  assert.equal(youtube.seekAccepted, false)
  assert.equal(youtube.restored, false)
  assert.match(youtube.reason, /Windows refused/)
  assert.equal(mediamonkey.restored, true)
  assert.equal(wmp.restored, true)
  assert.equal(f.pauses(), 2)
  assert.equal(f.report.cleanup.allPlayersPaused, true)
  assert.equal(f.report.cleanup.finalVolume.muted, true)
  assert.match(f.report.cleanup.error, /youtube/)
  assert.equal(f.commands.some(command => command.action === 'unmute'), false)
})
