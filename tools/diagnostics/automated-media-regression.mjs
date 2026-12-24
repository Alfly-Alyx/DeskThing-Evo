import { spawn, execFile } from 'node:child_process'
import { createInterface } from 'node:readline'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { promisify } from 'node:util'
import { basename, dirname, join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { SeekPropagationTracker, runSeekPhases } from './automated-media-regression-evidence.mjs'

// Independent OS-media commands only: no browser navigation, input, injected
// playback JavaScript, application launch, source change or volume-up command.
const options = new Map(process.argv.slice(2).map(arg => {
  const at = arg.indexOf('=')
  return at < 0 ? [arg, true] : [arg.slice(0, at), arg.slice(at + 1)]
}))
const flags = new Set(['--run', '--execute', '--discover', '--dry-run', '--help'])
const parameters = new Set(['--bridge', '--expected-audio', '--max-ms', '--switch-ms', '--outputDirectory', '--output', '--youtube-session', '--server-ws', '--require-artwork', '--only'])
for (const [key, value] of options) {
  if (flags.has(key) ? value !== true : !parameters.has(key) || value === true || !value.length) throw new Error(`Invalid option: ${key}; flags have no value, parameters use --name=value`)
}
const execute = options.has('--execute') || options.has('--run')
if (execute && options.has('--discover')) throw new Error('Choose --run or --discover, never both')
const discoverOnly = !execute
const delay = ms => new Promise(resolve => setTimeout(resolve, ms))
const runFile = promisify(execFile)
const appRoot = join(process.env.APPDATA || '', 'deskthing-evo')
const bridgePath = String(options.get('--bridge') || join(appRoot, 'apps/audio/server/windowsMediaBridge.ps1'))
const volumePath = join(appRoot, 'apps/audio/server/adjust_get_current_system_volume_vista_plus.exe')
const expectedAudio = options.has('--expected-audio') ? String(options.get('--expected-audio')) : null
const numericOption = (name, fallback, minimum, maximum) => {
  const value = Number(options.get(name) ?? fallback)
  if (!Number.isFinite(value) || value < minimum || value > maximum) throw new Error(`${name} must be between ${minimum} and ${maximum}`)
  return value
}
const maxRunMs = numericOption('--max-ms', 600000, 60000, 900000)
const switchLimitMs = numericOption('--switch-ms', 2500, 1000, 10000)
const requiredArtwork = new Set(options.has('--require-artwork') ? String(options.get('--require-artwork')).split(',') : [])
for (const kind of requiredArtwork) if (!['jriver', 'mediamonkey', 'wmp', 'youtube'].includes(kind)) throw new Error(`Unknown artwork player: ${kind}`)
const playerKinds = ['jriver', 'youtube', 'mediamonkey', 'wmp']
const caseIds = [
  ...playerKinds.flatMap(kind => ['progress', 'artwork', 'seek', 'native'].map(check => `${kind}:${check}`)),
  ...playerKinds.flatMap(first => playerKinds.filter(second => second !== first).map(second => `transition:${first}:${second}`))
]
const only = options.has('--only') ? String(options.get('--only')).split(',') : null
if (only) {
  for (const id of only) if (!caseIds.includes(id)) throw new Error(`Unknown case identifier: ${id || '(empty)'}`)
  if (new Set(only).size !== only.length) throw new Error('Duplicate case identifier in --only')
}
const selectedCaseIds = new Set(only || caseIds)
const outputDirectory = resolve(String(options.get('--outputDirectory') || '.staging'))
const outputPath = resolve(String(options.get('--output') || join(outputDirectory, `automated-media-regression-${Date.now()}.json`)))
const plan = {
  script: 'automated-media-regression',
  execute: 'node tools/diagnostics/automated-media-regression.mjs --run --outputDirectory=.staging',
  discover: 'node tools/diagnostics/automated-media-regression.mjs --discover --outputDirectory=.staging',
  phases: ['read initial settings/players/Windows sessions/volume', 'observe physical DeskThing read-only', 'verify system mute', 'per-player external pause/play/progress/seek', 'check loaded physical artwork/title and capture screenshot', 'native DeskThing socket play/pause/seek', 'all ordered player pairs: last started wins, then pause/resume', 'restore known positions while muted', 'confirm all tested players paused before restoring initial mute'],
  constraints: ['existing loaded media only', 'YouTube requires an explicit --youtube-session identifier from discovery; a Firefox session alone does not prove the page is YouTube', 'no new application or URL', 'mute verified immediately before every play and seek', 'no browser UI automation', 'JRiver seek requires an existing Windows session; its legacy bridge has no seek command', 'failed/unverified final pause leaves Windows muted', 'original playing states are recorded, but never automatically resumed at the end'],
  defaults: { bridgePath, expectedAudio, maxRunMs, switchLimitMs, requiredArtwork: [...requiredArtwork], outputPath },
  availableCaseIds: caseIds,
  selectedCaseIds: [...selectedCaseIds]
}
if (options.has('--dry-run') || options.has('--help')) {
  console.log(JSON.stringify(plan, null, 2))
  process.exit(0)
}
if (process.platform !== 'win32') throw new Error('This live regression harness requires Windows')
await mkdir(dirname(outputPath), { recursive: true })

const report = { startedAt: new Date().toISOString(), mode: execute ? 'execute' : 'discover', plan, initial: {}, cases: [], commands: [], statusReads: [], ownershipWaits: [], seekDiagnostics: [], frames: [], cleanup: {}, errors: [], excludedCaseIds: caseIds.filter(id => !selectedCaseIds.has(id)) }
const seekTracker = new SeekPropagationTracker(report.seekDiagnostics, { limitMs: switchLimitMs })
const log = (event, data = {}) => console.log(JSON.stringify({ at: new Date().toISOString(), event, ...data }))
const checkpoint = () => writeFile(outputPath, JSON.stringify(report, null, 2))
let abortReason = null
let abortAt = Date.now() + maxRunMs
process.once('SIGINT', () => { abortReason = 'SIGINT' })
process.once('SIGTERM', () => { abortReason = 'SIGTERM' })
const checkAbort = () => {
  if (abortReason || Date.now() > abortAt) throw new Error(abortReason || 'Maximum scenario duration reached')
}
const boundedFetch = (url) => fetch(url, { signal: AbortSignal.timeout(5000) })

class Bridge {
  child = null
  pending = new Map()
  nextId = 0
  open() {
    if (this.child) return
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'RemoteSigned', '-File', bridgePath], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
    this.child = child
    const lines = createInterface({ input: child.stdout })
    lines.on('line', line => {
      let response
      try { response = JSON.parse(line) } catch { return }
      const waiter = this.pending.get(response.requestId)
      if (!waiter || waiter.child !== child) return
      this.pending.delete(response.requestId)
      clearTimeout(waiter.timer)
      waiter.resolve(response)
    })
    child.stderr.on('data', data => {
      const text = data.toString().trim()
      if (text) report.errors.push({ at: Date.now(), bridgeDiagnostic: text.slice(0, 1500) })
    })
    const stopped = () => {
      lines.close()
      if (this.child === child) this.child = null
      for (const [id, waiter] of this.pending) {
        if (waiter.child !== child) continue
        clearTimeout(waiter.timer)
        this.pending.delete(id)
        waiter.resolve({ ok: false, error: 'diagnostic_bridge_stopped' })
      }
    }
    child.once('exit', stopped)
    child.once('error', stopped)
    child.stdin.on('error', stopped)
  }
  request(data, timeoutMs = 7000) {
    const readOnly = ['running_players', 'current', 'timeline', 'jriver_status', 'mediamonkey_status', 'wmp_status', 'active_audio_player'].includes(data.command)
    if (!readOnly && !execute) throw new Error('Transport is prohibited in discovery mode')
    this.open()
    const child = this.child
    const requestId = ++this.nextId
    return new Promise(resolve => {
      const timer = setTimeout(() => {
        this.pending.delete(requestId)
        resolve({ ok: false, error: `diagnostic_timeout:${data.command}` })
        // Do not replay an uncertain transport command. A later explicit pause
        // may use a fresh bridge during cleanup.
        if (this.child === child) this.child = null
        child.kill()
      }, timeoutMs)
      this.pending.set(requestId, { child, resolve, timer })
      try { child.stdin.write(`${JSON.stringify({ ...data, requestId })}\n`) }
      catch (error) {
        clearTimeout(timer)
        this.pending.delete(requestId)
        resolve({ ok: false, error: `diagnostic_write_failed:${error.message}` })
      }
    })
  }
  async close() {
    const child = this.child
    this.child = null
    if (!child) return
    child.stdin.end()
    await Promise.race([new Promise(resolve => child.once('exit', resolve)), delay(1500)])
    if (child.exitCode == null && child.signalCode == null) child.kill()
  }
}
const bridge = new Bridge()

async function readVolume() {
  const { stdout } = await runFile(volumePath, [], { windowsHide: true, timeout: 2500 })
  const match = stdout.trim().match(/^(\d+)\s+([01])(?:\s|$)/)
  if (!match || Number(match[1]) > 100) throw new Error('Windows volume/mute probe returned invalid data')
  return { volume: Number(match[1]), muted: match[2] === '1' }
}
async function ensureMuted() {
  let state = await readVolume()
  if (!state.muted) {
    await runFile(volumePath, ['mute'], { windowsHide: true, timeout: 2500 })
    state = await readVolume()
  }
  if (!state.muted) throw new Error('Windows mute could not be verified: transport blocked')
  return state
}

async function discoverWindowsSessions() {
  // This is a read-only Windows media API query; it does not connect to any
  // browser debugger or call playback/navigation methods.
  const script = String.raw`
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null=[Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager,Windows.Media.Control,ContentType=WindowsRuntime]
$null=[Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties,Windows.Media.Control,ContentType=WindowsRuntime]
$asTask=[System.WindowsRuntimeSystemExtensions].GetMethods()|Where-Object{$_.Name -eq 'AsTask' -and $_.IsGenericMethodDefinition -and $_.GetParameters().Count -eq 1}|Select-Object -First 1
function Await($operation,[Type]$type){$task=$asTask.MakeGenericMethod($type).Invoke($null,@($operation));$task.Wait();$task.Result}
$manager=Await ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]::RequestAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager])
$result=@()
foreach($session in $manager.GetSessions()){
  $playback=$session.GetPlaybackInfo();$timeline=$session.GetTimelineProperties()
  $media=Await ($session.TryGetMediaPropertiesAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties])
  $result += [pscustomobject]@{id=[string]$session.SourceAppUserModelId;title=[string]$media.Title;artist=[string]$media.Artist;isPlaying=($playback.PlaybackStatus.ToString() -eq 'Playing');durationMs=[math]::Max(0,($timeline.EndTime.Ticks-$timeline.StartTime.Ticks)/10000);positionMs=[math]::Max(0,($timeline.Position.Ticks-$timeline.StartTime.Ticks)/10000);canPlay=[bool]$playback.Controls.IsPlayEnabled;canPause=[bool]$playback.Controls.IsPauseEnabled;canSeek=[bool]$playback.Controls.IsPlaybackPositionEnabled}
}
ConvertTo-Json -InputObject @($result) -Compress -Depth 4
`
  const { stdout } = await runFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { windowsHide: true, timeout: 15000 })
  const sessions = JSON.parse(stdout.trim())
  return Array.isArray(sessions) ? sessions : sessions ? [sessions] : []
}

function collectSongs(packet, origin, depth = 0) {
  if (!packet || typeof packet !== 'object' || depth > 5) return
  if (('track_progress' in packet || 'progress' in packet) && ('track_name' in packet || 'song_title' in packet || 'is_playing' in packet)) {
    const song = { receivedAt: Date.now(), origin, hasThumbnail: typeof packet.thumbnail === 'string' && packet.thumbnail.trim().length > 0 }
    for (const key of ['id', 'source', 'device', 'device_id', 'track_name', 'song_title', 'artist', 'track_progress', 'track_duration', 'progress', 'duration', 'is_playing']) {
      if (key in packet) song[key] = packet[key]
    }
    report.frames.push(song)
    seekTracker.observeFrame(song)
    return
  }
  for (const [key, value] of Object.entries(packet)) {
    if (!/image|thumbnail|art/i.test(key) && value && typeof value === 'object') collectSongs(value, origin, depth + 1)
  }
}

class CdpObserver {
  pending = new Map()
  nextId = 0
  async connect(albumcover = false) {
    const targets = await (await boundedFetch('http://127.0.0.1:9223/json')).json()
    const target = targets.find(item => albumcover ? item.type === 'iframe' && /\/app\/albumcover\/(?:$|\?)/.test(item.url) : item.type === 'page' && item.title === 'DeskThing Client')
    if (!target?.webSocketDebuggerUrl) throw new Error(albumcover ? 'Album-cover application is not displayed on the physical DeskThing' : 'Physical DeskThing Client observer unavailable')
    this.socket = new WebSocket(target.webSocketDebuggerUrl)
    this.socket.addEventListener('message', event => {
      const data = JSON.parse(String(event.data))
      if (data.method === 'Network.webSocketFrameReceived') {
        try { collectSongs(JSON.parse(data.params.response.payloadData), 'physical-deskthing') } catch {}
      }
      const request = this.pending.get(data.id)
      if (request) {
        clearTimeout(request.timer)
        this.pending.delete(data.id)
        data.error ? request.reject(new Error(data.error.message)) : request.resolve(data.result)
      }
    })
    await Promise.race([new Promise((resolve, reject) => { this.socket.addEventListener('open', resolve, { once: true }); this.socket.addEventListener('error', reject, { once: true }) }), delay(5000).then(() => { throw new Error('Observer connection timed out') })])
    if (!albumcover) {
      await this.send('Network.enable')
      report.observer = { target: target.url, readOnly: true }
      this.albumcover = new CdpObserver()
      try { await this.albumcover.connect(true); report.observer.albumcoverAvailable = true }
      catch (error) { this.albumcover.close(); this.albumcover = null; report.observer.albumcoverAvailable = false; report.observer.albumcoverUnavailableReason = error.message }
    }
  }
  send(method, params = {}) {
    if (!['Network.enable', 'Runtime.evaluate', 'Page.captureScreenshot'].includes(method)) throw new Error('Observer method not allowed')
    return new Promise((resolve, reject) => {
      const id = ++this.nextId
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`Observer timeout: ${method}`)) }, 4000)
      this.pending.set(id, { resolve, reject, timer })
      this.socket.send(JSON.stringify({ id, method, params }))
    })
  }
  async bar() {
    const data = await this.send('Runtime.evaluate', { expression: `(function(){var b=document.querySelector('button[class*="transition-[height]"][class*="bg-zinc-900"]');var f=b&&b.lastElementChild;return {barWidth:b&&b.getBoundingClientRect().width,fillWidth:f&&f.getBoundingClientRect().width,fillStyle:f&&f.style.width,pauseButton:!!document.querySelector('button[aria-label="Pause"]'),playButton:!!document.querySelector('button[aria-label="Lecture"]')};})()`, returnByValue: true })
    return data.result?.value || null
  }
  async artwork() {
    if (!this.albumcover) return null
    const data = await this.albumcover.send('Runtime.evaluate', { expression: `(function(){var i=document.querySelector('.album-cover__image');var t=document.querySelector('.album-cover__title');var a=document.querySelector('.album-cover__artist');var r=i&&i.getBoundingClientRect();return {title:t&&t.textContent,artist:a&&a.textContent,imagePresent:!!i,complete:!!(i&&i.complete),naturalWidth:i&&i.naturalWidth,naturalHeight:i&&i.naturalHeight,displayWidth:r&&r.width,displayHeight:r&&r.height,imageSourceKind:i&&i.currentSrc?(i.currentSrc.indexOf('data:')===0?'data':'url'):null};})()`, returnByValue: true })
    return data.result?.value || null
  }
  async screenshot(label) {
    const result = await this.send('Page.captureScreenshot', { format: 'png' })
    if (!result?.data) throw new Error('The physical screenshot returned no image')
    const path = join(dirname(outputPath), `${basename(outputPath, '.json')}-${label}.png`)
    await writeFile(path, Buffer.from(result.data, 'base64'))
    return path
  }
  close() { this.albumcover?.close(); this.socket?.close() }
}

class DeskThingCommands {
  id = `diagnostic-audio-regression-${randomUUID()}`
  async connect() {
    if (!execute) throw new Error('Diagnostic command client is not created during discovery')
    const url = String(options.get('--server-ws') || 'ws://127.0.0.1:8891')
    const parsed = new URL(url)
    if (!['127.0.0.1', 'localhost'].includes(parsed.hostname)) throw new Error('The command socket must stay local')
    this.socket = new WebSocket(url)
    let pongReceived = false
    this.socket.addEventListener('message', event => {
      let data
      try { data = JSON.parse(String(event.data)) } catch { return }
      if (data.type === 'get' && data.request === 'manifest') {
        this.socket.send(JSON.stringify({ app: 'server', type: 'manifest', payload: { id: this.id, connectionId: this.id, name: 'Temporary audio regression diagnostic', short_name: 'Audio diagnostic', version: '0.11.2', description: 'Temporary local test client; closes after the regression scenario', author: 'DeskThing diagnostic', repository: '', reactive: false, compatibility: { server: '>=0.11.13', app: '>=0.11.0' }, context: { id: 'desktop', name: 'Local diagnostic', ip: '127.0.0.1', port: Number(parsed.port), method: 'websocket' } } }))
      } else if (data.type === 'ping') {
        this.socket.send(JSON.stringify({ app: 'server', type: 'pong', payload: this.id }))
      } else if (data.type === 'pong') pongReceived = true
      collectSongs(data, 'diagnostic-client')
    })
    await Promise.race([new Promise((resolve, reject) => { this.socket.addEventListener('open', resolve, { once: true }); this.socket.addEventListener('error', reject, { once: true }) }), delay(5000).then(() => { throw new Error('Local command socket unavailable') })])
    const deadline = Date.now() + 9000
    while (!pongReceived && Date.now() < deadline) {
      this.socket.send(JSON.stringify({ app: 'server', type: 'ping', payload: this.id }))
      await delay(300)
    }
    if (!pongReceived) throw new Error('Local command client handshake did not finish')
    report.commandClient = { id: this.id, url, route: 'native DeviceToDeskthing music messages', registryNote: 'No public client-removal endpoint exists; closing disconnects this exact diagnostic UUID. An inactive in-memory registry entry may remain until DeskThing restarts. No device configuration or database is edited.' }
  }
  async command(request, payload, player) {
    checkAbort()
    if (!['play', 'pause', 'seek'].includes(request)) throw new Error('Only native play/pause/seek are allowed')
    if (this.socket?.readyState !== WebSocket.OPEN) throw new Error('The native command socket is not connected')
    if (request === 'play' || request === 'seek') await ensureMuted()
    const data = { app: 'music', type: 'set', request, ...(payload == null ? {} : { payload }) }
    const at = Date.now()
    const targetDeviceId = player?.session?.id || latestPhysical()?.device_id
    this.socket.send(JSON.stringify(data))
    report.commands.push({ at, caseId: activeCase?.id ?? null, via: 'deskthing-native-socket', ...(targetDeviceId ? { targetDeviceId } : {}), ...data })
    if (request === 'seek' && targetDeviceId) seekTracker.otherSeek({ sessionId: targetDeviceId, targetMs: payload, at, via: 'deskthing-native-socket' })
  }
  async close() {
    report.cleanup.diagnosticClientId = this.id
    report.cleanup.diagnosticSocketCloseRequested = true
    if (!this.socket || this.socket.readyState === WebSocket.CLOSED) {
      report.cleanup.diagnosticSocketClosed = true
      return
    }
    const closed = new Promise(resolve => this.socket.addEventListener('close', () => resolve(true), { once: true }))
    this.socket.close()
    report.cleanup.diagnosticSocketClosed = await Promise.race([closed, delay(2000).then(() => false)])
    if (!report.cleanup.diagnosticSocketClosed) throw new Error('Diagnostic socket closure was not confirmed within 2000 ms')
  }
}

let observer = null
let commandClient = null
let players = []
let mutedByHarness = false
let cleanupStarted = false
let activeCase = null

async function observeOs(player, request, context, timeoutMs = 7000) {
  const observation = { id: report.statusReads.length, caseId: activeCase?.id ?? null, context, player: player.kind, beganAt: Date.now(), request }
  report.statusReads.push(observation)
  try {
    observation.response = await bridge.request(request, timeoutMs)
    return observation.response
  } catch (error) {
    observation.response = { ok: false, error: error.message }
    throw error
  } finally {
    observation.finishedAt = Date.now()
    observation.elapsedMs = observation.finishedAt - observation.beganAt
    seekTracker.observeStatus(observation)
    log('os-status', observation)
  }
}
async function status(player, context = 'status', timeoutMs = 7000) {
  const state = await observeOs(player, player.kind === 'youtube' ? { command: 'timeline', id: player.session.id } : { command: `${player.kind}_status` }, context, timeoutMs)
  return state.ok ? state : null
}
function matchPlayer(player, frame) {
  if (!frame) return false
  const identity = `${frame.device_id || ''} ${frame.device || ''}`
  if (player.kind === 'youtube') return frame.device_id ? frame.device_id === player.session.id : player.uniqueFirefoxSession && /firefox/i.test(identity)
  if (player.kind === 'jriver') return /jriver|media\s*(center|jukebox)/i.test(identity)
  if (player.kind === 'mediamonkey') return /mediamonkey|songs[- ]?db/i.test(identity)
  if (player.kind === 'wmp') return /wmplayer|windows media|microsoft\.media\.player|fallback:wmp/i.test(identity)
  return false
}
function latestPhysical() { return report.frames.findLast(frame => frame.origin === 'physical-deskthing') }
async function waitUntil(check, timeoutMs, label) {
  const at = Date.now()
  let result
  while (Date.now() - at < timeoutMs) {
    if (!cleanupStarted) checkAbort()
    result = await check()
    if (result) return { result, elapsedMs: Date.now() - at }
    await delay(150)
  }
  throw new Error(`${label} was not confirmed within ${timeoutMs} ms`)
}
async function waitOwner(player, playing, since, timeoutMs = switchLimitMs) {
  const evidence = { caseId: activeCase?.id ?? null, player: player.kind, playing, commandBeganAt: since, beganAt: Date.now(), deadlineAt: since + timeoutMs, observations: [] }
  report.ownershipWaits.push(evidence)
  let observing = true
  // Sample Windows independently of the physical-frame deadline. A slow OS
  // probe must neither extend that deadline nor delay noticing a valid frame.
  const observations = (async () => {
    while (observing) {
      const sample = { beganAt: Date.now(), physicalBefore: latestPhysical() ?? null }
      evidence.observations.push(sample)
      try {
        const [state, current] = await Promise.all([
          status(player, 'wait-owner'),
          observeOs(player, { command: 'current' }, 'wait-owner-current')
        ])
        Object.assign(sample, { state, current })
      } catch (error) { sample.error = error.message }
      sample.finishedAt = Date.now()
      sample.physicalAfter = latestPhysical() ?? null
      if (observing) await delay(200)
    }
  })()
  try {
    const outcome = await waitUntil(() => {
      const frame = latestPhysical()
      return frame && frame.receivedAt >= since && matchPlayer(player, frame) && frame.is_playing === playing ? frame : null
    }, Math.max(1, timeoutMs - (Date.now() - since)), `${player.kind} physical ownership (${playing ? 'playing' : 'paused'})`)
    const elapsedMs = outcome.result.receivedAt - since
    evidence.physical = outcome.result
    evidence.elapsedMs = elapsedMs
    if (elapsedMs > timeoutMs) throw new Error(`${player.kind} ownership arrived after ${elapsedMs} ms (limit ${timeoutMs})`)
    evidence.status = 'pass'
    return { ...outcome, elapsedMs }
  } catch (error) {
    evidence.status = 'fail'
    evidence.error = error.message
    evidence.physical = latestPhysical() ?? null
    throw error
  } finally {
    evidence.finishedAt = Date.now()
    observing = false
    await observations
    evidence.probesFinishedAt = Date.now()
    const lastState = evidence.observations.findLast(sample => sample.state)?.state
    evidence.lastObservedOsMatches = lastState ? lastState.isPlaying === playing : null
    log('ownership-wait', evidence)
  }
}
async function waitProgressBaseline(player, since, evidence) {
  const deadlineAt = since + switchLimitMs
  // Reuse the existing physical-seek position tolerance and visual pixel
  // margin. The ownership deadline still starts before the original Play.
  Object.assign(evidence, { commandBeganAt: since, deadlineAt, positionToleranceMs: 3000, minimumBarTolerancePx: 1, samples: [] })
  while (Date.now() < deadlineAt) {
    checkAbort()
    const sample = { beganAt: Date.now() }
    evidence.samples.push(sample)
    sample.windows = await status(player, 'progress-initial-alignment')
    sample.physical = latestPhysical() ?? null
    sample.bar = await observer.bar()
    sample.observedAt = Date.now()
    const state = sample.windows
    const frame = sample.physical
    const bar = sample.bar
    const framePosition = Number(frame?.track_progress ?? frame?.progress)
    const frameDuration = Number(frame?.track_duration ?? frame?.duration)
    const validWindows = state?.isPlaying === true && Number.isFinite(state.durationMs) && state.durationMs > 0 && Number.isFinite(state.positionMs) && state.positionMs >= 0 && state.positionMs <= state.durationMs
    if (validWindows && bar?.barWidth > 0 && Number.isFinite(bar.fillWidth)) {
      sample.expectedBarWidth = Math.min(1, state.positionMs / state.durationMs) * bar.barWidth
      sample.barTolerancePx = Math.max(1, evidence.positionToleranceMs / state.durationMs * bar.barWidth)
      sample.barDifferencePx = Math.abs(bar.fillWidth - sample.expectedBarWidth)
    }
    sample.aligned = Boolean(validWindows && frame?.receivedAt >= since && matchPlayer(player, frame) && frame.is_playing === true &&
      frameDuration > 0 && Math.abs(frameDuration - state.durationMs) < 1000 && Number.isFinite(framePosition) &&
      Math.abs(framePosition - state.positionMs) <= evidence.positionToleranceMs &&
      sample.barDifferencePx != null && sample.barDifferencePx <= sample.barTolerancePx)
    if (sample.aligned && sample.observedAt <= deadlineAt) {
      evidence.status = 'aligned'
      evidence.alignmentMs = sample.observedAt - since
      evidence.alignedAt = sample.observedAt
      return sample
    }
    if (Date.now() < deadlineAt) await delay(Math.min(150, deadlineAt - Date.now()))
  }
  evidence.status = 'fail'
  evidence.failedAt = Date.now()
  throw new Error(`${player.kind} initial Windows/physical progress alignment was not confirmed within the original ${switchLimitMs} ms Play deadline`)
}
async function osCommand(player, action, positionMs, { diagnosePausedSeek = false } = {}) {
  if (!execute) throw new Error('Transport prohibited in discovery mode')
  if (!cleanupStarted) checkAbort()
  if (action === 'play' || action === 'seek') {
    const muted = await ensureMuted()
    report.commands.push({ at: Date.now(), caseId: activeCase?.id ?? null, guard: 'verified-system-mute', muted: muted.muted, volume: muted.volume, player: player.kind, before: action })
  }
  const data = player.kind === 'youtube' || (action === 'seek' && player.kind === 'jriver')
    ? { command: action, id: player.session?.id, ...(positionMs == null ? {} : { positionMs }) }
    : { command: `${player.kind}_${action}`, ...(positionMs == null ? {} : { positionMs }) }
  if (action === 'seek' && !player.canSeek) throw new Error(`${player.kind} has no supported seek command`)
  const at = Date.now()
  const seekDiagnostic = diagnosePausedSeek && player.kind === 'youtube'
    ? seekTracker.begin({ caseId: activeCase?.id ?? null, sessionId: player.session.id, targetMs: positionMs, commandBeganAt: at, title: player.initial.title, artist: player.initial.artist })
    : null
  const response = await bridge.request(data)
  const command = { at, finishedAt: Date.now(), caseId: activeCase?.id ?? null, via: 'windows-media-api', player: player.kind, ...data, response, elapsedMs: Date.now() - at, ...(seekDiagnostic ? { seekDiagnosticId: seekDiagnostic.id } : {}) }
  report.commands.push(command)
  if (response.ok && player.kind === 'youtube' && action === 'seek') seekTracker.otherSeek({ sessionId: player.session.id, targetMs: positionMs, at, via: 'windows-media-api' })
  if (seekDiagnostic) seekTracker.commandResult(seekDiagnostic, command)
  if (!response.ok) throw new Error(`${player.kind} ${action} failed: ${response.error || 'not accepted'}`)
  return command
}
async function pauseAll() {
  const failures = []
  for (const player of players) {
    try { await osCommand(player, 'pause') } catch (error) { failures.push(`${player.kind}: ${error.message}`) }
  }
  for (const player of players) {
    try { await waitUntil(async () => { const state = await status(player); return state && state.isPlaying === false ? state : null }, 3500, `${player.kind} paused`) }
    catch (error) { failures.push(error.message) }
  }
  if (failures.length) throw new Error(failures.join('; '))
}
async function verifyMutedThroughout(milliseconds) {
  const until = Date.now() + milliseconds
  while (Date.now() < until) {
    checkAbort()
    if (!(await readVolume()).muted) {
      await ensureMuted()
      throw new Error('Windows mute changed unexpectedly during the scenario')
    }
    await delay(Math.min(400, Math.max(1, until - Date.now())))
  }
}
class SkippedCase extends Error {}
async function caseOf(id, name, body) {
  if (!selectedCaseIds.has(id)) return
  checkAbort()
  const item = { id, name, beganAt: Date.now(), details: {}, evidence: { firstStatusRead: report.statusReads.length, firstFrame: report.frames.length } }
  report.cases.push(item)
  activeCase = item
  log('case-start', { id, name })
  try { Object.assign(item.details, await body(item.details)); item.status = 'pass' }
  catch (error) {
    if (error instanceof SkippedCase) { item.status = 'skipped'; item.reason = error.message; return }
    item.status = 'fail'
    item.error = error.message
    item.evidence.failedAt = Date.now()
    item.evidence.lastPhysicalBeforeCleanup = latestPhysical() ?? null
    item.evidence.lastStatusReadBeforeCleanup = report.statusReads.length - 1
    await ensureMuted()
    // A failed assertion may be followed by other independent cases, but a
    // failed pause ends the sequence immediately and leaves mute engaged.
    await pauseAll()
    try { item.failureScreenshot = await observer?.screenshot(`case-${report.cases.length}-failed`) }
    catch (captureError) { item.failureScreenshotError = captureError.message }
  } finally {
    item.elapsedMs = Date.now() - item.beganAt
    item.evidence.lastStatusRead = report.statusReads.length - 1
    item.evidence.lastFrame = report.frames.length - 1
    seekTracker.caseOutcome(item.id, item.status, item.error, item.evidence.failedAt)
    activeCase = null
    await checkpoint()
    log('case-end', { name, status: item.status, elapsedMs: item.elapsedMs, error: item.error })
  }
}
function skip(name, reason, id) {
  if (id && !selectedCaseIds.has(id)) return
  report.cases.push({ ...(id ? { id } : {}), name, status: 'skipped', reason })
  log('case-skipped', { id, name, reason })
}
const normalizeMediaText = value => String(value || '').normalize('NFKC').replace(/\s+/gu, ' ').trim()

async function testPlayer(player) {
  await caseOf(`${player.kind}:progress`, `${player.kind}: external pause/resume and live progress`, async details => {
    await pauseAll()
    const at = Date.now()
    await osCommand(player, 'play')
    await waitUntil(async () => (await status(player))?.isPlaying, 4000, `${player.kind} OS play`)
    const owner = await waitOwner(player, true, at)
    details.switchMs = owner.elapsedMs
    details.initialAlignment = {}
    const baseline = await waitProgressBaseline(player, at, details.initialAlignment)
    const before = baseline.windows
    const barBefore = baseline.bar
    Object.assign(details, { before, barBefore, beforeObservedAt: baseline.observedAt })
    if (!(barBefore?.barWidth > 0) || !Number.isFinite(barBefore.fillWidth)) throw new Error('Physical progress bar could not be observed; no visual progress result can be claimed')
    await verifyMutedThroughout(1800)
    const after = await status(player)
    const barAfter = await observer.bar()
    Object.assign(details, { after, barAfter, afterObservedAt: Date.now() })
    if (!before || !after || after.isPlaying !== true) throw new Error('OS playback state became unavailable or stopped during the progress check')
    const rawOsPositionDeltaMs = after.positionMs - before.positionMs
    Object.assign(details, { rawOsPositionDeltaMs, osPositionSemantics: player.kind === 'youtube' ? 'Windows timeline anchor; visible progress checked independently' : 'live COM position' })
    // Windows browsers may publish a timeline anchor at intervals rather than
    // a continuously advancing position. COM-backed players report it live.
    if (player.kind !== 'youtube' && rawOsPositionDeltaMs < 500) throw new Error('OS position did not advance during playback')
    const frame = latestPhysical()
    if (!matchPlayer(player, frame) || !frame.is_playing) throw new Error('Physical DeskThing lost the playing owner')
    if (!(barAfter?.barWidth > 0) || !Number.isFinite(barAfter.fillWidth)) throw new Error('Physical progress bar disappeared during playback')
    if (barAfter.fillWidth <= barBefore.fillWidth && after.positionMs < after.durationMs - 1000) throw new Error('Physical DeskThing progress bar did not advance')
    const pauseAt = Date.now()
    details.pauseCommandBeganAt = pauseAt
    await osCommand(player, 'pause')
    await waitUntil(async () => (await status(player))?.isPlaying === false, 3500, `${player.kind} OS pause`)
    const physicalPause = await waitOwner(player, false, pauseAt, 4000)
    details.physicalPause = physicalPause.result
    const paused = await status(player)
    const pausedBar = await observer.bar()
    Object.assign(details, { paused, pausedBar, pausedObservedAt: Date.now() })
    await verifyMutedThroughout(900)
    const stillPaused = await status(player)
    const stillPausedBar = await observer.bar()
    Object.assign(details, { stillPaused, stillPausedBar, stillPausedObservedAt: Date.now(), pausedOsPositionToleranceMs: 450, pausedBarTolerancePx: 1, pausedPositionDeltaMs: paused && stillPaused ? stillPaused.positionMs - paused.positionMs : null, pausedBarDeltaPx: pausedBar && stillPausedBar ? stillPausedBar.fillWidth - pausedBar.fillWidth : null })
    if (!paused || !stillPaused || stillPaused.isPlaying || Math.abs(stillPaused.positionMs - paused.positionMs) > 450) throw new Error('Paused position continued advancing')
    if (!matchPlayer(player, latestPhysical()) || latestPhysical().is_playing !== false) throw new Error('Physical DeskThing did not remain paused')
    if (!(pausedBar?.barWidth > 0) || !(stillPausedBar?.barWidth > 0) || !Number.isFinite(pausedBar.fillWidth) || !Number.isFinite(stillPausedBar.fillWidth)) throw new Error('Paused physical progress bar could not be observed')
    if (Math.abs(stillPausedBar.fillWidth - pausedBar.fillWidth) > 1) throw new Error('Physical progress bar kept moving while the player was paused')
    return details
  })
  if (!observer.albumcover) skip(`${player.kind}: physical artwork`, report.observer.albumcoverUnavailableReason, `${player.kind}:artwork`)
  else await caseOf(`${player.kind}:artwork`, `${player.kind}: physical artwork and matching title`, async details => {
    await pauseAll()
    const at = Date.now()
    await osCommand(player, 'play')
    await waitOwner(player, true, at)
    if (!requiredArtwork.has(player.kind) && !latestPhysical()?.hasThumbnail) {
      await osCommand(player, 'pause')
      await waitUntil(async () => (await status(player))?.isPlaying === false, 4000, `${player.kind} paused after artwork skip`)
      throw new SkippedCase('No thumbnail was supplied by this player; this media is not declared as requiring artwork')
    }
    const displayed = await waitUntil(async () => {
      const frame = latestPhysical()
      if (!matchPlayer(player, frame) || !frame.hasThumbnail) return null
      const artwork = await observer.artwork()
      return artwork?.complete && artwork.naturalWidth > 0 && artwork.naturalHeight > 0 && artwork.displayWidth > 0 && artwork.displayHeight > 0 && normalizeMediaText(artwork.title) === normalizeMediaText(frame.track_name || frame.song_title)
        ? { ...artwork, receivedTitle: frame.track_name || frame.song_title, deviceId: frame.device_id, frameReceivedAt: frame.receivedAt }
        : null
    }, 10000, `${player.kind} matching artwork loaded on the physical DeskThing`)
    details.displayed = displayed.result
    const screenshot = await observer.screenshot(`${player.kind}-artwork`)
    details.screenshot = screenshot
    await osCommand(player, 'pause')
    await waitUntil(async () => (await status(player))?.isPlaying === false, 4000, `${player.kind} paused after artwork`)
    return { displayed: displayed.result, screenshot }
  })
  if (!player.canSeek) skip(`${player.kind}: external seek`, 'The existing bridge exposes no seek for this player and no compatible Windows session was discovered', `${player.kind}:seek`)
  else await caseOf(`${player.kind}:seek`, `${player.kind}: external seek while paused and playing`, async details => {
    await pauseAll()
    const before = await status(player)
    details.before = before
    if (!before || before.durationMs < 15000) throw new Error('No sufficiently long, finite current track for a bounded seek')
    const targets = [Math.min(before.durationMs - 7000, Math.max(3000, before.durationMs * 0.2)), Math.min(before.durationMs - 5000, Math.max(6000, before.durationMs * 0.4))].map(Math.round)
    details.targets = targets
    details.phases = {}
    const capturePhysical = async phase => {
      phase.physicalObservedAt = Date.now()
      phase.physical = latestPhysical() ?? null
      phase.lastStatusRead = report.statusReads.length - 1
      phase.lastFrame = report.frames.length - 1
      try { phase.physicalBar = await observer.bar() }
      catch (error) { phase.physicalBarError = error.message }
    }
    await runSeekPhases([
      ['paused', async phase => {
        phase.firstStatusRead = report.statusReads.length
        phase.firstFrame = report.frames.length
        phase.targetMs = targets[0]
        phase.osTimeoutMs = 4000
        phase.osToleranceMs = 1800
        try {
          const command = await osCommand(player, 'seek', targets[0], { diagnosePausedSeek: true })
          phase.command = command
          if (command.seekDiagnosticId != null) phase.seekDiagnosticId = command.seekDiagnosticId
          phase.osApplied = (await waitUntil(async () => { const current = await status(player, 'seek-paused'); return current && current.durationMs > 0 && Math.abs(current.positionMs - targets[0]) < 1800 && !current.isPlaying ? current : null }, 4000, `${player.kind} paused seek`)).result
          // Paused external seeks do not necessarily change the selected owner.
          // Preserve physical evidence without inventing that selection policy.
          phase.physicalAssertion = 'Observation only; a paused seek is confirmed by Windows, and does not require taking ownership'
        } finally { await capturePhysical(phase) }
      }],
      ['playing', async phase => {
        phase.firstStatusRead = report.statusReads.length
        phase.firstFrame = report.frames.length
        phase.targetMs = targets[1]
        phase.osTimeoutMs = 4000
        phase.osToleranceMs = 2500
        phase.physicalTimeoutMs = 4000
        phase.physicalToleranceMs = 3000
        try {
          // This is the single Play already planned by the original scenario.
          // Its mute guard still applies even when the paused phase failed.
          const at = Date.now()
          await osCommand(player, 'play')
          phase.owner = (await waitOwner(player, true, at)).result
          const command = await osCommand(player, 'seek', targets[1])
          phase.command = command
          const seekAt = command.finishedAt
          phase.osApplied = (await waitUntil(async () => { const current = await status(player, 'seek-playing'); return current && current.durationMs > 0 && Math.abs(current.positionMs - targets[1]) < 2500 ? current : null }, 4000, `${player.kind} playing seek`)).result
          phase.physicalApplied = (await waitUntil(() => { const frame = latestPhysical(); return frame && frame.receivedAt >= seekAt && matchPlayer(player, frame) && Math.abs(Number(frame.track_progress ?? frame.progress) - targets[1]) < 3000 ? frame : null }, 4000, `${player.kind} physical progress after external seek`)).result
          await osCommand(player, 'pause')
        } finally { await capturePhysical(phase) }
      }]
    ], details.phases)
    return details
  })
  if (!commandClient) return
  await caseOf(`${player.kind}:native`, `${player.kind}: DeskThing native command route`, async details => {
    details.route = 'native local WebSocket → MusicService → Audio local Evo'
    details.seekStatus = 'not-reached'
    await pauseAll()
    const at = Date.now()
    await osCommand(player, 'play')
    await waitOwner(player, true, at)
    await commandClient.command('pause')
    await waitUntil(async () => (await status(player))?.isPlaying === false, 4000, `${player.kind} DeskThing pause`)
    await commandClient.command('play')
    await waitUntil(async () => (await status(player))?.isPlaying === true, 4000, `${player.kind} DeskThing play`)
    let target = null
    const current = await status(player)
    details.seekInitialState = current
    if (!player.canSeek) {
      details.seekStatus = 'skipped'
      details.seekReason = 'No supported seek command is available for this player'
    } else if (!current || !Number.isFinite(current.durationMs) || current.durationMs <= 0) {
      details.seekStatus = 'skipped'
      details.seekReason = 'Windows did not publish a positive finite duration; the native seek was not exercised'
    } else if (current.durationMs <= 15000) {
      details.seekStatus = 'skipped'
      details.seekReason = 'The current media is too short for the existing bounded native seek scenario'
    } else {
      target = Math.round(Math.min(current.durationMs - 6000, Math.max(4000, current.durationMs * 0.3)))
      details.seekTarget = target
      details.seekStatus = 'running'
      try {
        await commandClient.command('seek', target, player)
        details.seekApplied = (await waitUntil(async () => { const next = await status(player); return next && Math.abs(next.positionMs - target) < 2500 ? next : null }, 4000, `${player.kind} DeskThing seek`)).result
        details.seekStatus = 'pass'
      } catch (error) {
        details.seekStatus = 'fail'
        details.seekReason = error.message
        throw error
      }
    }
    await commandClient.command('pause')
    await waitUntil(async () => (await status(player))?.isPlaying === false, 4000, `${player.kind} final DeskThing pause`)
    return { route: 'native local WebSocket → MusicService → Audio local Evo', seekTarget: target }
  })
}

async function cleanup() {
  cleanupStarted = true
  report.cleanup.beganAt = new Date().toISOString()
  if (mutedByHarness) {
    try {
      await ensureMuted()
      await pauseAll()
      report.cleanup.allPlayersPaused = false
      report.cleanup.positions = []
      report.cleanup.positionRestorationErrors = []
      const currentWindowsSessions = players.some(player => player.kind === 'youtube' && player.canSeek) ? await discoverWindowsSessions() : []
      for (const player of players) {
        if (!player.canSeek || !Number.isFinite(player.initial.positionMs)) continue
        const restoration = { player: player.kind, positionMs: player.initial.positionMs, seekAccepted: false, restored: false, beganAt: new Date().toISOString() }
        report.cleanup.positions.push(restoration)
        try {
          const current = await status(player)
          restoration.before = current
          const currentSession = player.kind === 'youtube' ? currentWindowsSessions.find(session => session.id === player.session.id) : null
          const sameMedia = player.kind === 'youtube'
            ? player.initial.title && currentSession?.title === player.initial.title && currentSession?.artist === player.initial.artist
            : current?.id && current.id === player.initial.id
          if (!current || !sameMedia) throw new Error('Current media changed or became unavailable; do not seek unrelated media')
          await osCommand(player, 'seek', player.initial.positionMs)
          restoration.seekAccepted = true
          await waitUntil(async () => {
            const restored = await status(player)
            restoration.lastObservedOs = restored
            // A Firefox 0/0 timeline is unavailable, not proof of a seek to zero.
            const validTimeline = player.kind !== 'youtube' || (Number.isFinite(restored?.durationMs) && restored.durationMs > 0)
            return restored && validTimeline && Number.isFinite(restored.positionMs) && Math.abs(restored.positionMs - player.initial.positionMs) < 1800 ? restored : null
          }, 4000, `${player.kind} original position`)
          restoration.restored = true
        } catch (error) {
          const missingYoutubeTimeline = player.kind === 'youtube' && restoration.seekAccepted && !(Number.isFinite(restoration.lastObservedOs?.durationMs) && restoration.lastObservedOs.durationMs > 0)
          restoration.reason = missingYoutubeTimeline
            ? `Windows did not publish a positive finite duration; the accepted YouTube restoration seek could not be confirmed. ${error.message}`
            : error.message
          report.cleanup.positionRestorationErrors.push({ player: player.kind, reason: restoration.reason })
        } finally {
          restoration.finishedAt = new Date().toISOString()
        }
      }
      if (report.cleanup.positionRestorationErrors.length) {
        report.cleanup.error = `Position restoration was not confirmed: ${report.cleanup.positionRestorationErrors.map(item => `${item.player}: ${item.reason}`).join('; ')}`
      }
      // Seeking can change a player's transport state. Confirm pause again
      // immediately before allowing the original Windows mute state back.
      await pauseAll()
      report.cleanup.allPlayersPaused = true
      report.cleanup.finalMuteBeforeRestore = await readVolume()
      const remainingSessions = await discoverWindowsSessions()
      report.cleanup.remainingPlayingWindowsSessions = remainingSessions.filter(session => session.isPlaying).map(session => ({ id: session.id, title: session.title }))
      const anyFailure = report.cases.some(item => item.status === 'fail') || report.errors.some(item => item.fatal) || Boolean(report.cleanup.error)
      const unverifiedExisting = report.initial.unverifiedExistingPlayers?.length > 0 || report.cleanup.remainingPlayingWindowsSessions.length > 0
      if (!report.initial.volume.muted && !anyFailure && !unverifiedExisting) {
        await runFile(volumePath, ['unmute'], { windowsHide: true, timeout: 2500 })
      }
      if (anyFailure || unverifiedExisting) report.cleanup.muteKeptForSafety = true
      report.cleanup.finalVolume = await readVolume()
      report.cleanup.initialMuteRestored = report.cleanup.finalVolume.muted === report.initial.volume.muted
    } catch (error) {
      report.cleanup.allPlayersPaused = false
      report.cleanup.error = error.message
      report.cleanup.initialMuteRestored = false
      try { report.cleanup.finalVolume = await ensureMuted() } catch (muteError) { report.cleanup.muteError = muteError.message }
      try { await pauseAll(); report.cleanup.allPlayersPaused = true }
      catch (pauseError) { report.cleanup.pauseError = pauseError.message }
    }
  }
  try { await commandClient?.close() } catch (error) { report.cleanup.commandCloseError = error.message; report.cleanup.error ??= error.message }
  try { observer?.close() } catch (error) { report.cleanup.observerCloseError = error.message }
  try { await bridge.close() } catch (error) { report.cleanup.bridgeCloseError = error.message }
  report.finishedAt = new Date().toISOString()
  seekTracker.finish(Date.now())
  report.summary = {
    passed: report.cases.filter(item => item.status === 'pass').length,
    failed: report.cases.filter(item => item.status === 'fail').length,
    skipped: report.cases.filter(item => item.status === 'skipped').length,
    allTestedPlayersPaused: report.cleanup.allPlayersPaused ?? null,
    initialMuteRestored: report.cleanup.initialMuteRestored ?? null,
    mediaInitiallyPlayingWereLeftPaused: mutedByHarness ? report.cleanup.allPlayersPaused === true : null
  }
  await checkpoint()
  log('complete', { outputPath, summary: report.summary, cleanupError: report.cleanup.error })
}

try {
  const [settings, apps, manifest, volume, windowsSessions] = await Promise.all([
    readFile(join(appRoot, 'settings.json'), 'utf8').then(JSON.parse),
    readFile(join(appRoot, 'apps.json'), 'utf8').then(JSON.parse),
    readFile(join(appRoot, 'apps/audio/manifest.json'), 'utf8').then(JSON.parse),
    readVolume(),
    discoverWindowsSessions()
  ])
  const audioSources = Object.entries(apps).filter(([id, item]) => id === 'audio' || item.manifest?.isAudioSource || item.manifest?.tags?.includes('audiosource')).map(([id, item]) => ({ id, running: item.running, enabled: item.enabled, version: item.manifest?.version }))
  report.initial = { volume, windowsSessions, selectedSource: settings.music_playbackLocation, audioVersion: manifest.version, audioSources, unverifiedExistingPlayers: [] }
  if (settings.music_playbackLocation !== 'audio' || audioSources.filter(item => item.running).map(item => item.id).join(',') !== 'audio') throw new Error('Audio local Evo must remain the sole selected/running source')
  if (execute && expectedAudio && manifest.version !== expectedAudio) throw new Error(`Expected installed Audio local Evo ${expectedAudio}; found ${manifest.version}`)
  const running = await bridge.request({ command: 'running_players' }, 15000)
  if (!running.ok) throw new Error('Existing player inventory is unavailable')
  for (const kind of ['jriver', 'mediamonkey', 'wmp']) {
    if (!running.players.includes(kind)) { skip(`${kind}: available media`, 'Player is not already running; it will not be launched'); continue }
    const initial = await status({ kind }, 'initial-discovery', 12000)
    if (!initial?.title || !Number.isFinite(initial.positionMs)) {
      const error = report.statusReads.at(-1)?.response?.error || 'invalid status'
      report.initial.unverifiedExistingPlayers.push({ kind, error })
      skip(`${kind}: available media`, `Current media could not be read: ${error}`)
      continue
    }
    const session = windowsSessions.find(item => kind === 'jriver' ? /jriver|media\s*(center|jukebox)/i.test(item.id) : kind === 'mediamonkey' ? /mediamonkey|songs-db/i.test(item.id) : /wmplayer|microsoft\.media\.player/i.test(item.id))
    players.push({ kind, initial, session, canSeek: kind !== 'jriver' || Boolean(session?.canSeek) })
  }
  const firefoxSessions = windowsSessions.filter(item => /firefox/i.test(item.id))
  const requestedSession = options.get('--youtube-session')
  const firefox = requestedSession ? firefoxSessions.find(item => item.id === requestedSession) : null
  if (firefox?.title) players.splice(Math.min(1, players.length), 0, { kind: 'youtube', session: firefox, uniqueFirefoxSession: firefoxSessions.length === 1, initial: { ...firefox, ok: true }, canSeek: Boolean(firefox.canSeek), identification: 'The operator explicitly identified this session as YouTube with --youtube-session; the harness does not inspect or navigate the browser' })
  else if (firefox) {
    report.initial.unverifiedExistingPlayers.push({ kind: 'youtube', error: 'Firefox session has no readable media title' })
    skip('youtube: existing Firefox session', 'Firefox session has no readable media title')
  }
  else skip('youtube: existing Firefox session', requestedSession ? 'The explicitly requested Firefox session is not available' : firefoxSessions.length ? 'Firefox sessions exist but no --youtube-session was explicitly identified; do not claim YouTube coverage' : 'No existing Firefox media session')
  report.initial.players = players
  log('discovery', { players: players.map(player => ({ kind: player.kind, isPlaying: player.initial.isPlaying, durationMs: player.initial.durationMs, positionMs: player.initial.positionMs, canSeek: player.canSeek })), existingFirefoxSessions: firefoxSessions.map(session => ({ id: session.id, title: session.title, isPlaying: session.isPlaying })), volume, outputPath })
  await checkpoint()
  if (discoverOnly && !execute) {
    report.discoveryOnly = true
  } else {
    if (!players.length) throw new Error('No already loaded, readable media is available for regression')
    observer = new CdpObserver()
    await observer.connect()
    await ensureMuted()
    mutedByHarness = true
    await pauseAll()
    commandClient = new DeskThingCommands()
    try { await commandClient.connect() } catch (error) { await commandClient.close(); commandClient = null; skip('DeskThing native command route', error.message) }
    for (const player of players) await testPlayer(player)
    for (const first of players) for (const second of players) {
      if (first === second) continue
      await caseOf(`transition:${first.kind}:${second.kind}`, `transition ${first.kind} → ${second.kind} → ${first.kind}`, async details => {
        await pauseAll()
        let at = Date.now()
        await osCommand(first, 'play')
        await waitOwner(first, true, at)
        at = Date.now()
        await osCommand(second, 'play')
        const switched = await waitOwner(second, true, at)
        details.forwardMs = switched.elapsedMs
        await verifyMutedThroughout(700)
        if (!matchPlayer(second, latestPhysical())) throw new Error('The older player reclaimed ownership while the new player was playing')
        await osCommand(second, 'pause')
        await osCommand(first, 'pause')
        details.firstPaused = (await waitUntil(async () => { const state = await status(first); return state?.isPlaying === false ? state : null }, 3500, `${first.kind} paused before resume`)).result
        details.firstPauseConfirmedAt = Date.now()
        at = Date.now()
        await osCommand(first, 'play')
        const returned = await waitOwner(first, true, at)
        return { forwardMs: switched.elapsedMs, returnMs: returned.elapsedMs, bothPlayersStayedOpen: true }
      })
    }
    for (const id of selectedCaseIds) {
      if (report.cases.some(item => item.id === id)) continue
      const needed = id.startsWith('transition:') ? id.split(':').slice(1) : [id.split(':')[0]]
      const unavailable = needed.filter(kind => !players.some(player => player.kind === kind))
      skip(id, unavailable.length ? `Required existing media unavailable: ${unavailable.join(', ')}` : 'Required native command route is unavailable', id)
    }
  }
} catch (error) {
  report.errors.push({ at: Date.now(), fatal: error.message })
  log('fatal', { message: error.message })
  process.exitCode = 1
} finally {
  await cleanup()
  if (report.cases.some(item => item.status === 'fail') || report.cleanup.error) process.exitCode = 1
}
