'use strict'
// Local synthetic filesystem tests. All device paths in a COPY of install.sh
// are redirected into a fresh workspace fixture. mount/id/stat are mocks.
// The production script, live Linux mounts, processes and USB are never used.
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const { spawnSync } = require('node:child_process')
const crypto = require('node:crypto')
const repo = path.resolve(__dirname, '../../..')
const bundle = path.join(repo, 'DeskThingServer/resources/scripts/usb_isolation')
const startup = path.join(repo, 'DeskThingServer/resources/scripts/restart_script/rootfs/etc/init.d/S49usbgadget')
const parent = path.join(__dirname, 'out')
fs.mkdirSync(parent, { recursive: true })
const root = fs.mkdtempSync(path.join(parent, 'installer-fixtures-'))
function linuxPath(p) { return '/mnt/' + p[0].toLowerCase() + p.slice(2).replaceAll('\\', '/') }
const linuxRoot = linuxPath(root)
const source = fs.readFileSync(path.join(bundle, 'install-slot.sh'), 'utf8')
assert(source.includes('PATH=/usr/sbin:/usr/bin:/sbin:/bin'))
const cases = ['cycle', 'bad-vendor', 'bad-adbd', 'composite', 'bad-payload', 'startup-sibling', 'rollback', 'install-requires-rw', 'already-rw', 'stage-symlink']
for (const name of cases) {
  const base = path.join(root, name)
  const linuxBase = linuxPath(base)
  const write = (relative, content) => {
    const file = path.join(base, relative)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, content)
  }
  for (const dir of ['sys/kernel/config/usb_gadget/g1/functions/ffs.adb', 'sys/kernel/config/usb_gadget/g1/configs/c.1', 'usr/lib', 'var/run', 'tmp/evo-usb-isolation-test', 'mock-bin']) fs.mkdirSync(path.join(base, dir), { recursive: true })
  write('sys/kernel/config/usb_gadget/g1/idVendor', name === 'bad-vendor' ? '0x1234\n' : '0x1d6b\n')
  write('sys/kernel/config/usb_gadget/g1/idProduct', '0x1014\n')
  write('sys/kernel/config/usb_gadget/g1/strings/0x409/product', 'Superbird\n')
  if (name === 'composite') fs.mkdirSync(path.join(base, 'sys/kernel/config/usb_gadget/g1/functions/rndis.usb0'))
  write('usr/bin/adbd', name === 'bad-adbd' ? 'unknown firmware' : fs.readFileSync(path.join(repo, 'tools/usb-isolation/out/device-adbd')))
  write('lib/ld-linux-armhf.so.3', 'fixture loader is never executed')
  write('etc/init.d/S49usbgadget', '#!/bin/sh\necho original-startup\n')
  if (name === 'startup-sibling') write('etc/init.d/S49usbgadget.before-test', '#!/bin/sh\necho unsafe-backup\n')
  write('dev/system_a', 'fake block A')
  write('dev/system_b', 'fake block B')
  write('proc/mounts', `${linuxBase}/dev/root / ext4 ${name === 'already-rw' ? 'rw' : 'ro'} 0 0\n`)
  const originalPath = '/usr/sbin:/usr/bin:/sbin:/bin'
  let redirected = source.replace('PATH=' + originalPath, 'PATH=__FIXTURE_PATH__')
  redirected = redirected.replace(/\/(?:sys|usr|var|etc|proc|lib|tmp|dev)\//g, prefix => linuxBase + prefix)
  assert(redirected.includes('[ -b "$slot_device" ]'))
  redirected = redirected.replace('[ -b "$slot_device" ]', '[ -f "$slot_device" ]')
  redirected = redirected.replace('PATH=__FIXTURE_PATH__', `PATH=${linuxBase}/mock-bin:/usr/bin:/bin`)
  // Syntax-check uses the host shell, not a nonexistent shell in the fixture.
  for (const file of ['launch-adbd.sh', 'libevo_ffs_descriptor.so', 'profile', 'manifest.sha256']) write('tmp/evo-usb-isolation-test/' + file, fs.readFileSync(path.join(bundle, file)))
  write('tmp/evo-usb-isolation-test/S49usbgadget', fs.readFileSync(startup))
  write('tmp/evo-usb-isolation-test/install-slot.sh', redirected)
  write('tmp/evo-usb-isolation-test/install.sh', '#!/bin/sh\n# Coordinator fixture: never executed by engine tests.\nexit 0\n')
  if (name === 'bad-payload') write('tmp/evo-usb-isolation-test/libevo_ffs_descriptor.so', 'corrupt')
  write('mock-bin/id', '#!/bin/sh\nprintf "0\\n"\n')
  write('mock-bin/stat', '#!/bin/sh\nprintf "0\\n"\n')
  write('mock-bin/sync', '#!/bin/sh\nexit 0\n')
  write('mock-bin/mount', `#!/bin/sh
printf '%s\\n' "$*" >> "$EVO_TEST_FIXTURE/mount.log"
case "$*" in
  '-o remount,rw /') printf '/dev/root / ext4 rw 0 0\\n' > "$EVO_TEST_FIXTURE/proc/mounts";;
  '-o remount,ro /') [ ! -e "$EVO_TEST_FIXTURE/fail-ro" ] || exit 77; printf '/dev/root / ext4 ro 0 0\\n' > "$EVO_TEST_FIXTURE/proc/mounts";;
  *) echo forbidden-mount >&2; exit 78;;
esac
`)
  write('mock-bin/mv', `#!/bin/sh
if [ -e "$EVO_TEST_FIXTURE/fail-startup-once" ] && [ ! -e "$EVO_TEST_FIXTURE/failure-fired" ] && [ "$2" = "$EVO_TEST_FIXTURE/etc/init.d/S49usbgadget" ]; then
  : > "$EVO_TEST_FIXTURE/failure-fired"
  exit 77
fi
exec /bin/mv "$@"
`)
  if (name === 'rollback') write('fail-startup-once', '')
}
const runner = linuxPath(path.join(__dirname, 'test_installer_fixtures.sh'))
const result = spawnSync('wsl.exe', ['-d', 'Debian', '--exec', '/bin/sh', runner, linuxRoot], { encoding: 'utf8', timeout: 180000 })
process.stdout.write(result.stdout || '')
process.stderr.write(result.stderr || '')
assert.equal(result.error, undefined)
assert.equal(result.status, 0, `Fixture runner failed: ${root}`)
// Verify the shipped artifacts were not changed by fixture creation or tests.
assert.equal(crypto.createHash('sha256').update(fs.readFileSync(path.join(bundle, 'libevo_ffs_descriptor.so'))).digest('hex'), 'a9bf2f1370daf8a28299bbef359ba6e074e6a424bc1d74f1f1033da9faae4421')
console.log('PASS: 10 isolated installation fixture scenarios; retained evidence at ' + root)
