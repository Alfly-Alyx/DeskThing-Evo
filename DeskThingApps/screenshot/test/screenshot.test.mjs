import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import {
  SAFE_SERIAL, discoverDevice, encodeService, parseDevices, selectDevice, serverPorts
} from '../server/adb.mjs'
import { CAPTURE_PARAMS, selectPage, validatePng, saveCapture } from '../server/capture.mjs'
import { readFileSync } from 'node:fs'

const thing = (port = 5038) => ({
  serial: 'CAR_THING_01', state: 'device', port,
  product: 'spotify-car-thing', model: 'Car_Thing'
})
const client = (serial = 'CAR_THING_01', id = serial) => ({
  clientId: id, identifiers: { adb: { id: serial, active: true } }
})

test('ADB framing is length-prefixed and accepts no empty request', () => {
  assert.equal(encodeService('host:devices-l').toString(), '000ehost:devices-l')
  assert.throws(() => encodeService(''))
})

test('ADB inventory parser retains only explicit fields and ignores unrelated unsafe identities', () => {
  assert.deepEqual(parseDevices(
    'CAR_THING_01\tdevice product:spotify-car-thing model:Car_Thing transport_id:9\n', 5038
  ), [thing()])
  assert.deepEqual(parseDevices(
    '192.168.1.128:38989 device product:phone model:Phone\n' +
    'safe device product:x product:y\n' +
    'CAR_THING_01 device product:spotify-car-thing model:Car_Thing\n', 5037
  ), [{ ...thing(), port: 5037 }])
  assert.equal(SAFE_SERIAL.test('CAR_THING_01'), true)
})

test('server selection uses only an existing local port configuration', () => {
  assert.deepEqual(serverPorts('auto', ''), [5038, 5037])
  assert.deepEqual(serverPorts('evo', ''), [5038])
  assert.deepEqual(serverPorts('standard', ''), [5037])
  assert.deepEqual(serverPorts('auto', '5040'), [5040])
  for (const bad of ['0', '65536', 'x', '5037.5']) assert.throws(() => serverPorts('auto', bad))
})

test('phones are ignored and exactly one SDK-linked Car Thing is selected', () => {
  const phone = { serial: 'PHONE_01', state: 'device', port: 5037, product: 'pixel', model: 'Phone' }
  assert.deepEqual(selectDevice([client(), client('PHONE_01')], [phone, thing()]), {
    ...thing(), clientId: 'CAR_THING_01'
  })
})

test('duplicate servers, multiple DeskThings and stale SDK clients fail closed', () => {
  assert.throws(() => selectDevice([client()], [thing(5038), thing(5037)]))
  assert.throws(() => selectDevice([client(), client('CAR_THING_02')], [
    thing(), { ...thing(), serial: 'CAR_THING_02' }
  ]))
  assert.throws(() => selectDevice([client()], []))
  assert.throws(() => selectDevice([client()], [thing()], { preferredSerial: '../bad' }))
})

test('triggering client or configured serial selects one of several DeskThings', () => {
  const second = { ...thing(), serial: 'CAR_THING_02' }
  const clients = [client(), client('CAR_THING_02')]
  assert.equal(selectDevice(clients, [thing(), second], { clientId: 'CAR_THING_02' }).serial, 'CAR_THING_02')
  assert.equal(selectDevice(clients, [thing(), second], { preferredSerial: 'CAR_THING_01' }).serial, 'CAR_THING_01')
})

test('only the exact parent DeskThing page is accepted from Chromium', () => {
  const valid = { type: 'page', url: 'file:///usr/share/qt-superbird-app/webapp/index.html#/app/image',
    webSocketDebuggerUrl: 'ws://localhost:2222/devtools/page/ABC_123' }
  assert.equal(selectPage([valid]), '/devtools/page/ABC_123')
  assert.throws(() => selectPage([{ ...valid, type: 'iframe' }]))
  assert.throws(() => selectPage([{ ...valid, url: 'https://example.test/' }]))
  assert.throws(() => selectPage([valid, { ...valid }]))
  assert.throws(() => selectPage([{ ...valid, webSocketDebuggerUrl: 'ws://example.test/devtools/page/x' }]))
})

test('capture targets the complete visible compositor view', () => {
  assert.deepEqual(CAPTURE_PARAMS, { format: 'png', fromSurface: false })
  assert.equal(Object.isFrozen(CAPTURE_PARAMS), true)
})

test('the app declares capture as its selection action', () => {
  const manifest = JSON.parse(readFileSync(new URL('../deskthing/manifest.json', import.meta.url), 'utf8'))
  assert.equal(manifest.version, '0.1.1')
  assert.equal(manifest.launchAction, 'capture')
})

function pngFixture(width = 800, height = 480) {
  const png = Buffer.alloc(57)
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(png)
  png.writeUInt32BE(13, 8); png.write('IHDR', 12); png.writeUInt32BE(width, 16); png.writeUInt32BE(height, 20)
  png.writeUInt32BE(0, 33); png.write('IDAT', 37)
  png.writeUInt32BE(0, 45); png.write('IEND', 49)
  return png
}

test('PNG validation checks signature, dimensions and complete chunk boundaries', () => {
  const result = validatePng(pngFixture().toString('base64'))
  assert.equal(result.width, 800)
  assert.equal(result.height, 480)
  assert.throws(() => validatePng(Buffer.from('not png').toString('base64')))
  assert.throws(() => validatePng(pngFixture(0, 480).toString('base64')))
  assert.throws(() => validatePng(pngFixture().subarray(0, 53).toString('base64')))
})

test('automatic mode asks the standard ADB server only when EVO has no DeskThing', async () => {
  const desk = (serial, port) => ({ serial, state: 'device', port, product: 'spotify-car-thing', model: 'Car_Thing' })
  const clients = [{ clientId: 'c1', identifiers: { adb: { id: 'DESK1', active: true } } }]
  const asked = []
  const found = await discoverDevice(clients, { mode: 'auto', customPort: '',
    listDevices: async (port) => { asked.push(port); return port === 5038 ? [desk('DESK1', 5038)] : [] } })
  assert.equal(found.port, 5038)
  assert.deepEqual(asked, [5038])

  asked.length = 0
  const fallback = await discoverDevice(clients, { mode: 'auto', customPort: '',
    listDevices: async (port) => {
      asked.push(port)
      if (port === 5038) throw new Error('not running')
      return [desk('DESK1', 5037)]
    } })
  assert.equal(fallback.port, 5037)
  assert.deepEqual(asked, [5038, 5037])
})

test('capture saving creates the configured directory and never overwrites a file', async () => {
  const root = await mkdtemp(join(tmpdir(), 'deskthing-screenshot-test-'))
  const directory = join(root, 'captures')
  try {
    const saved = await saveCapture({ png: pngFixture(), width: 800, height: 480 }, directory)
    assert.match(saved.path, /DeskThing-[0-9TZ-]+-[0-9a-f]{8}\.png$/)
    assert.doesNotMatch(saved.path, /CAR_THING/)
    assert.deepEqual(await readFile(saved.path), pngFixture())
    await assert.rejects(() => saveCapture({ png: pngFixture(), width: 1, height: 1 }, 'relative'))
  } finally { await rm(root, { recursive: true, force: true }) }
})
