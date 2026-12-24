import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { test } from 'node:test'

test('production COM read dispatch preserves fresh JRiver data, arguments and error cleanup',
  { skip: process.platform !== 'win32', timeout: 30_000 }, () => {
    const stdout = execFileSync(
      path.join(process.env.SystemRoot || 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe'),
      ['-NoProfile', '-NonInteractive', '-File', fileURLToPath(new URL('./dispatchRead.test.ps1', import.meta.url))],
      { windowsHide: true, encoding: 'utf8', timeout: 25_000, maxBuffer: 1024 * 1024 }
    )
    const cases = JSON.parse(stdout.trim().replace(/^\uFEFF/, ''))
    assert.equal(Object.keys(cases).length, 11)
    assert.deepEqual(Object.entries(cases).filter(([, result]) => result !== 'pass'), [])
  })
