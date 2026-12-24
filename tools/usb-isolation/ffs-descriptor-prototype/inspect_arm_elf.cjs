'use strict'
// Read-only inspection. This script never loads or executes the library.
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const file = path.resolve(process.argv[2] || path.join(__dirname, 'out/libevo_ffs_descriptor.so'))
const b = fs.readFileSync(file)
assert.equal(b.subarray(0, 4).toString('hex'), '7f454c46')
assert.equal(b[4], 1, 'ELF32 required')
assert.equal(b[5], 1, 'Little-endian required')
assert.equal(b.readUInt16LE(16), 3, 'Shared object required')
assert.equal(b.readUInt16LE(18), 40, 'ARM required')
assert.equal(b.readUInt32LE(36) & 0xff000000, 0x05000000, 'EABI5 required')
assert.equal(b.readUInt32LE(36) & 0x400, 0x400, 'Hard-float ABI required')
const sections = []
for (let i = 0; i < b.readUInt16LE(48); ++i) {
  const at = b.readUInt32LE(32) + i * b.readUInt16LE(46)
  sections.push({ type: b.readUInt32LE(at + 4), offset: b.readUInt32LE(at + 16),
    size: b.readUInt32LE(at + 20), link: b.readUInt32LE(at + 24), entrySize: b.readUInt32LE(at + 36) })
}
function stringAt(at) { return b.toString('utf8', at, b.indexOf(0, at)) }
const needed = [], versions = new Map(), imports = [], exportedSymbols = []
for (const s of sections) {
  const strings = sections[s.link]
  if (s.type === 6) {
    for (let at = s.offset; at < s.offset + s.size; at += 8)
      if (b.readUInt32LE(at) === 1) needed.push(stringAt(strings.offset + b.readUInt32LE(at + 4)))
  }
  if (s.type === 0x6ffffffe) {
    for (let at = s.offset; at < s.offset + s.size;) {
      let aux = at + b.readUInt32LE(at + 8)
      for (let i = 0; i < b.readUInt16LE(at + 2); ++i) {
        versions.set(b.readUInt16LE(aux + 6) & 0x7fff, stringAt(strings.offset + b.readUInt32LE(aux + 8)))
        const next = b.readUInt32LE(aux + 12)
        if (!next) break
        aux += next
      }
      const next = b.readUInt32LE(at + 12)
      if (!next) break
      at += next
    }
  }
}
const versionSection = sections.find(s => s.type === 0x6fffffff)
for (const s of sections.filter(s => s.type === 11)) {
  const strings = sections[s.link]
  for (let at = s.offset, index = 0; at < s.offset + s.size; at += s.entrySize, ++index) {
    const name = stringAt(strings.offset + b.readUInt32LE(at))
    if (!name) continue
    const versionId = versionSection ? b.readUInt16LE(versionSection.offset + 2 * index) & 0x7fff : 0
    const entry = { name, version: versions.get(versionId) || null, weak: (b[at + 12] >> 4) === 2 }
    if (b.readUInt16LE(at + 14) === 0) imports.push(entry)
    else if ((b[at + 13] & 3) === 0) exportedSymbols.push(name)
  }
}
assert(needed.includes('libc.so.6'))
assert(needed.includes('libdl.so.2'), 'glibc 2.28 needs libdl for dlsym')
assert(needed.every(name => ['libc.so.6', 'libdl.so.2'].includes(name)), 'Unexpected dynamic dependency')
for (const version of versions.values()) {
  assert(/^GLIBC_\d+\.\d+(?:\.\d+)?$/.test(version), `Unexpected ABI version ${version}`)
  const parts = version.slice(6).split('.').map(Number)
  assert(parts[0] < 2 || (parts[0] === 2 && parts[1] <= 17), `Too recent: ${version}`)
}
assert(exportedSymbols.includes('write'))
assert(!exportedSymbols.includes('evo_ffs_transform'), 'Pure helper must stay hidden')
assert(imports.some(entry => entry.name === 'dlsym'))
assert(imports.some(entry => entry.name === 'readlink'))
assert(imports.some(entry => entry.name === 'fcntl'))
assert(imports.some(entry => entry.name === 'close'))
let stackExecutable = null
for (let i = 0; i < b.readUInt16LE(44); ++i) {
  const at = b.readUInt32LE(28) + i * b.readUInt16LE(42)
  if (b.readUInt32LE(at) === 0x6474e551) stackExecutable = Boolean(b.readUInt32LE(at + 24) & 1)
}
assert.equal(stackExecutable, false, 'Non-executable stack required')
console.log(JSON.stringify({ file, length: b.length, sha256: crypto.createHash('sha256').update(b).digest('hex'),
  architecture: 'ARM ELF32 EABI5 hard-float', needed, imports, exports: exportedSymbols,
  versions: [...versions.values()], stackExecutable, status: 'PASS', executed: false }, null, 2))
