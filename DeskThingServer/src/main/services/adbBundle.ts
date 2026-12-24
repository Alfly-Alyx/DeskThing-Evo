import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'

export const ADB_SOURCE_HASHES: Record<string, string> = {
  'adb.exe': 'e1657ca239bcf53f60dd622a8476d51b8df3c2a3169f7b6082142942560627ed',
  'AdbWinApi.dll': 'fd96c88a315ba271018c0b54e7d696aba16d6bac132d9afc49b60cb14e4a822c',
  'AdbWinUsbApi.dll': '25bb8b33eeb702b340defcf078eb249420c885b8f4fedfc3fc56ada66bcdbc14'
}
export const EVO_ADB_HASH = '106fa581ab2e282b68c83849c597819600b4ab4386680780caa25fb6fb048c22'
export const EVO_USB_GUID = '{A3E947AF-6E98-4B0C-9D86-38D91B97E1C2}'
export const hashAdbFile = (bytes: Buffer): string =>
  createHash('sha256').update(bytes).digest('hex')

/** Derive the private native backend locally; never alter the signed source. */
export function derivePrivateAdb(original: Buffer): Buffer {
  assert.equal(hashAdbFile(original), ADB_SOURCE_HASHES['adb.exe'], 'Unsupported ADB source')
  assert.equal(original.length, 5857056)
  assert.equal(original.subarray(0, 2).toString(), 'MZ')
  const pe = original.readUInt32LE(0x3c)
  assert.equal(original.readUInt32LE(pe), 0x00004550)
  assert.equal(original.readUInt16LE(pe + 4), 0x014c)
  const optional = pe + 24
  assert.equal(original.readUInt16LE(optional), 0x010b)
  assert.equal(optional + 64, 208)
  assert.equal(optional + 128, 272)
  const certificateStart = original.readUInt32LE(272)
  const certificateSize = original.readUInt32LE(276)
  assert.equal(certificateStart, 5846528)
  assert.equal(certificateSize, 10528)
  assert.equal(certificateStart + certificateSize, original.length)
  const sectionTable = optional + original.readUInt16LE(pe + 20)
  let lastSectionEnd = 0
  let guidIsReadOnly = false
  for (let i = 0; i < original.readUInt16LE(pe + 6); i++) {
    const at = sectionTable + i * 40
    const start = original.readUInt32LE(at + 20)
    const end = start + original.readUInt32LE(at + 16)
    lastSectionEnd = Math.max(lastSectionEnd, end)
    if (0x447924 >= start && 0x447934 <= end) {
      assert.equal(original.readUInt32LE(at + 36), 0x40000040)
      guidIsReadOnly = true
    }
  }
  assert.equal(lastSectionEnd, certificateStart)
  assert.ok(guidIsReadOnly)
  const oldGuid = Buffer.from('d4e02ff7cbcb7d4088149ed673d0dd6b', 'hex')
  const newGuid = Buffer.from('af47e9a3986e0c4b9d8638d91b97e1c2', 'hex')
  assert.equal(original.indexOf(oldGuid), 0x447924)
  assert.equal(original.indexOf(oldGuid, 0x447925), -1)
  assert.equal(original.indexOf(newGuid), -1)
  const derived = Buffer.from(original.subarray(0, certificateStart))
  newGuid.copy(derived, 0x447924)
  // Remove Google's signature entirely: this locally modified file is unsigned,
  // not a Google-signed executable with an invalid signature attached.
  derived.fill(0, 272, 280)
  derived.fill(0, 208, 212)
  assert.equal(hashAdbFile(derived), EVO_ADB_HASH)
  return derived
}
