import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

const bridge = readFileSync(new URL('../server/windowsVolumeBridge.ps1', import.meta.url), 'utf8').replace(/\r\n/g, '\n')

test('native flyout clipping preserves foreign regions, supports DPI changes and has an explicit undo',
  { skip: process.platform !== 'win32', timeout: 30_000 }, () => {
    const stdout = execFileSync(
      path.join(process.env.SystemRoot || 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe'),
      ['-NoProfile', '-NonInteractive', '-File', fileURLToPath(new URL('./nativeVolumeFlyout.test.ps1', import.meta.url))],
      { windowsHide: true, encoding: 'utf8', timeout: 25_000, maxBuffer: 1024 * 1024 }
    )
    const cases = JSON.parse(stdout.trim().replace(/^\uFEFF/, ''))
    assert.equal(Object.keys(cases).length, 27)
    assert.deepEqual(Object.entries(cases).filter(([, result]) => result !== 'pass'), [])
  })

test('the historical native volume implementation is unchanged', () => {
  const implementation = bridge.match(/public static class EvoWindowsVolume\n\{[\s\S]*?\n\}\n'@/)[0]
  // Fingerprint of the user-validated class from commit 9213d41, normalized LF.
  assert.equal(createHash('sha256').update(implementation).digest('hex'), '8c04f2afba39bd56c13351517a88af95e195d55405567f77284e2b848dacaac9')
})

test('display customization has no input, playback, timer or process API', () => {
  const display = bridge.slice(bridge.indexOf('public static class EvoNativeVolumeFlyout'), bridge.indexOf('public static class EvoWindowsVolume'))
  assert.doesNotMatch(display, /SendMessage|SendInput|keybd_event|SetMute|SetMasterVolume|EvoWindowsVolume|Start-Sleep|Thread\.Sleep|Process\.Start|Timer\b|TransportControls/)
  const displayCommands = bridge.match(/if \(\$request\.command -eq 'flyout_full'[\s\S]*?\n    \}/)[0]
  assert.doesNotMatch(displayCommands, /EvoWindowsVolume|appCommand|Start-Sleep/)
  assert.match(displayCommands, /continue/)
  assert.equal((bridge.match(/\[void\]\[EvoNativeVolumeFlyout\]::Compact\(\)/g) || []).length, 2)
})

test('full and compact JSON commands bypass the volume control path',
  { skip: process.platform !== 'win32', timeout: 30_000 }, () => {
    const result = spawnSync(
      path.join(process.env.SystemRoot || 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe'),
      ['-NoProfile', '-NonInteractive', '-File', fileURLToPath(new URL('./nativeVolumeFlyout.test.ps1', import.meta.url)), '-Protocol'],
      { windowsHide: true, encoding: 'utf8', timeout: 25_000,
        input: '{"command":"flyout_full","requestId":1}\n{"command":"flyout_compact","requestId":2}\n' }
    )
    assert.equal(result.status, 0, result.stderr)
    assert.deepEqual(result.stdout.trim().replace(/^\uFEFF/, '').split(/\r?\n/).map(JSON.parse), [
      { requestId: 1, ok: true }, { requestId: 2, ok: true }
    ])
    assert.deepEqual(result.stderr.trim().split(/\r?\n/), ['display:full', 'display:compact'])
  })
