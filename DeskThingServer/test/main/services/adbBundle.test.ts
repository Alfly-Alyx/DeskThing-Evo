import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { derivePrivateAdb, EVO_ADB_HASH, hashAdbFile } from '../../../src/main/services/adbBundle'

describe('local private ADB derivation', () => {
  const original = readFileSync(resolve('adb_source/win/adb.exe'))
  it('changes only the GUID and removes the old signature without changing the source', () => {
    const sourceHash = hashAdbFile(original)
    const derived = derivePrivateAdb(original)
    expect(hashAdbFile(derived)).toBe(EVO_ADB_HASH)
    expect(hashAdbFile(original)).toBe(sourceHash)
    expect(derived.length).toBe(5846528)
    expect(derived.readUInt32LE(272)).toBe(0)
    expect(derived.readUInt32LE(276)).toBe(0)
    const permitted = (i: number): boolean =>
      (i >= 208 && i < 212) || (i >= 272 && i < 280) || (i >= 0x447924 && i < 0x447934)
    let unexpected = 0
    for (let i = 0; i < derived.length; i++) {
      if (original[i] !== derived[i] && !permitted(i)) unexpected++
    }
    expect(unexpected).toBe(0)
  })
  it('refuses modified input before making any derivative', () => {
    const altered = Buffer.from(original)
    altered[1000] ^= 1
    expect(() => derivePrivateAdb(altered)).toThrow('Unsupported ADB source')
  })
  it('refuses unrelated or truncated binaries', () => {
    expect(() => derivePrivateAdb(original.subarray(0, 100))).toThrow()
  })
})
