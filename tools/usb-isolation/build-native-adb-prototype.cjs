// Experimental Windows native-backend ADB copy. Never patches an installed binary.
// The native API enumerates ANDROID_USB_CLASS_ID; replace that single read-only
// GUID with the EVO interface GUID. This does NOT isolate a libusb backend.
'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')

const SOURCE_DIR = path.resolve(__dirname, '../../DeskThingServer/adb_source/win')
const OUTPUT_DIR = path.resolve(__dirname, 'out/native-adb-35-prototype')
const ANDROID_GUID = '{F72FE0D4-CBCB-407D-8814-9ED673D0DD6B}'
const EVO_GUID = '{A3E947AF-6E98-4B0C-9D86-38D91B97E1C2}'
const EXPECTED_OFFSET = 0x447924
const EXPECTED_INPUTS = {
  'adb.exe': 'e1657ca239bcf53f60dd622a8476d51b8df3c2a3169f7b6082142942560627ed',
  'AdbWinApi.dll': 'fd96c88a315ba271018c0b54e7d696aba16d6bac132d9afc49b60cb14e4a822c',
  'AdbWinUsbApi.dll': '25bb8b33eeb702b340defcf078eb249420c885b8f4fedfc3fc56ada66bcdbc14'
}

const sha256 = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex')
function windowsGuidBytes(guid) {
  const b = Buffer.from(guid.replace(/[{}-]/g, ''), 'hex')
  assert.equal(b.length, 16)
  b.subarray(0, 4).reverse()
  b.subarray(4, 6).reverse()
  b.subarray(6, 8).reverse()
  return b
}
function occurrences(bytes, pattern) {
  const offsets = []
  for (let i = bytes.indexOf(pattern); i >= 0; i = bytes.indexOf(pattern, i + 1)) offsets.push(i)
  return offsets
}

// Verify every source and the PE layout before making any output.
const inputs = Object.fromEntries(Object.entries(EXPECTED_INPUTS).map(([name, hash]) => {
  const bytes = fs.readFileSync(path.join(SOURCE_DIR, name))
  assert.equal(sha256(bytes), hash, `${name}: source differs from reviewed ADB 35.0.1`)
  return [name, bytes]
}))
const original = inputs['adb.exe']
assert.equal(original.subarray(0, 2).toString(), 'MZ')
assert.equal(original.length, 5857056)
const pe = original.readUInt32LE(0x3c)
assert.equal(original.readUInt32LE(pe), 0x00004550)
assert.equal(original.readUInt16LE(pe + 4), 0x014c, 'Expected x86 PE')
const optionalHeader = pe + 24
assert.equal(original.readUInt16LE(optionalHeader), 0x010b, 'Expected PE32')
const sectionCount = original.readUInt16LE(pe + 6)
const sectionTable = optionalHeader + original.readUInt16LE(pe + 20)
let containingSection
for (let i = 0; i < sectionCount; i++) {
  const at = sectionTable + i * 40
  const rawStart = original.readUInt32LE(at + 20)
  const rawLength = original.readUInt32LE(at + 16)
  if (EXPECTED_OFFSET >= rawStart && EXPECTED_OFFSET + 16 <= rawStart + rawLength) {
    containingSection = original.subarray(at, at + 8).toString().replace(/\0/g, '')
    assert.equal(original.readUInt32LE(at + 36), 0x40000040, 'GUID must reside in read-only data')
  }
}
assert.equal(containingSection, '.rdata')
const androidBytes = windowsGuidBytes(ANDROID_GUID)
const evoBytes = windowsGuidBytes(EVO_GUID)
assert.deepEqual(occurrences(original, androidBytes), [EXPECTED_OFFSET])
assert.deepEqual(occurrences(original, evoBytes), [])
const patched = Buffer.from(original)
evoBytes.copy(patched, EXPECTED_OFFSET)
assert.deepEqual(occurrences(patched, androidBytes), [])
assert.deepEqual(occurrences(patched, evoBytes), [EXPECTED_OFFSET])
assert.ok(original.subarray(0, EXPECTED_OFFSET).equals(patched.subarray(0, EXPECTED_OFFSET)))
assert.ok(original.subarray(EXPECTED_OFFSET + 16).equals(patched.subarray(EXPECTED_OFFSET + 16)))

const manifest = {
  purpose: 'Test only: native Windows USB backend GUID isolation; not a release binary',
  version: '35.0.1-11580240',
  androidInterfaceGuid: ANDROID_GUID,
  evoInterfaceGuid: EVO_GUID,
  patchOffset: `0x${EXPECTED_OFFSET.toString(16)}`,
  patchLength: 16,
  sourceSha256: EXPECTED_INPUTS,
  outputSha256: { ...EXPECTED_INPUTS, 'adb.exe': sha256(patched) },
  signature: 'Modifying the GUID invalidates the existing Google Authenticode signature. Do not distribute this prototype.',
  backend: 'Requires ADB_LIBUSB=0 in the environment of the dedicated server process',
  dedicatedPort: 5038,
  deviceSelection: 'All verified DeskThing interfaces assigned the EVO GUID; no fixed serial or physical USB port',
  limitation: 'Standard libusb-based ADB may discover the USB interface independently of its Windows interface GUID.'
}

// Deterministic, non-destructive reruns: pre-existing files must already match.
const outputs = { ...inputs, 'adb.exe': patched, 'manifest.json': Buffer.from(JSON.stringify(manifest, null, 2) + '\n') }
for (const [name, bytes] of Object.entries(outputs)) {
  const destination = path.join(OUTPUT_DIR, name)
  if (fs.existsSync(destination)) assert.ok(fs.readFileSync(destination).equals(bytes), `Refusing to overwrite different ${destination}`)
}
fs.mkdirSync(OUTPUT_DIR, { recursive: true })
for (const [name, bytes] of Object.entries(outputs)) {
  const destination = path.join(OUTPUT_DIR, name)
  if (!fs.existsSync(destination)) fs.writeFileSync(destination, bytes, { flag: 'wx' })
}
console.log(JSON.stringify({ outputDirectory: OUTPUT_DIR, ...manifest }, null, 2))
