'use strict'
// Read-only ELF/fixture audit. Never executes adbd or writes a file.
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const source = path.resolve(__dirname, '../out/device-adbd')
const elf = fs.readFileSync(source)
assert.equal(crypto.createHash('sha256').update(elf).digest('hex'),
  'e27bebab84cb387ff4ba9ae26f9d56bc6bc86e81907f6f79c648a308d9c266f1')
assert.equal(elf.subarray(0, 4).toString('hex'), '7f454c46')
assert.equal(elf[4], 1)
assert.equal(elf[5], 1)
assert.equal(elf.readUInt16LE(18), 40)
assert.equal(elf.readUInt32LE(36) & 0x400, 0x400)
const fixtureText = fs.readFileSync(path.join(__dirname, 'fixture.h'), 'utf8')
const initializer = fixtureText.match(/evo_ffs_legacy_fixture\[\]\s*=\s*\{([^}]+)\}/)[1]
const fixture = Buffer.from(Array.from(initializer.matchAll(/0x([0-9a-f]{2})/g), m => parseInt(m[1], 16)))
assert.equal(fixture.length, 62)
assert.equal(elf.indexOf(fixture), 92844)
assert.equal(elf.indexOf(fixture, 92845), -1)
let interpreter
for (let i = 0; i < elf.readUInt16LE(44); ++i) {
  const header = elf.readUInt32LE(28) + i * elf.readUInt16LE(42)
  if (elf.readUInt32LE(header) !== 3) continue
  const offset = elf.readUInt32LE(header + 4)
  const length = elf.readUInt32LE(header + 16)
  interpreter = elf.subarray(offset, offset + length - 1).toString('ascii')
}
assert.equal(interpreter, '/lib/ld-linux-armhf.so.3')
const sections = []
for (let i = 0; i < elf.readUInt16LE(48); ++i) {
  const header = elf.readUInt32LE(32) + i * elf.readUInt16LE(46)
  sections.push({ type: elf.readUInt32LE(header + 4), offset: elf.readUInt32LE(header + 16),
    size: elf.readUInt32LE(header + 20), link: elf.readUInt32LE(header + 24),
    entrySize: elf.readUInt32LE(header + 36) })
}
function stringAt(offset) { return elf.toString('utf8', offset, elf.indexOf(0, offset)) }
const needed = []
let writeImported = false
for (const section of sections) {
  const strings = sections[section.link]
  if (section.type === 6) {
    for (let at = section.offset; at < section.offset + section.size; at += 8)
      if (elf.readUInt32LE(at) === 1) needed.push(stringAt(strings.offset + elf.readUInt32LE(at + 4)))
  }
  if (section.type === 11) {
    for (let at = section.offset; at < section.offset + section.size; at += section.entrySize)
      if (stringAt(strings.offset + elf.readUInt32LE(at)) === 'write') {
        assert.equal(elf.readUInt16LE(at + 14), 0)
        assert.equal(elf[at + 12] & 15, 2)
        writeImported = true
      }
  }
}
assert.equal(writeImported, true)
console.log(JSON.stringify({ source, length: elf.length, interpreter, machine: 'ARM32 hard-float',
  needed, writeImported, fixtureOffset: 92844, fixtureLength: fixture.length,
  status: 'PASS', deviceExecuted: false }, null, 2))
