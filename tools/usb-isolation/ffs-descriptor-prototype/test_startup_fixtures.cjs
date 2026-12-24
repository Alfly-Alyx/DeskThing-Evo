'use strict'
// Path-redirected S49 policy tests. Fake configfs files and fake launcher only;
// no real USB, adbd, mounts, watchdog, PID signaling, or device execution.
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const { spawnSync } = require('node:child_process')
const repo = path.resolve(__dirname, '../../..')
const source = fs.readFileSync(path.join(repo, 'DeskThingServer/resources/scripts/restart_script/rootfs/etc/init.d/S49usbgadget'), 'utf8')
const root = fs.mkdtempSync(path.join(__dirname, 'out/startup-fixtures-'))
const linuxPath = p => '/mnt/' + p[0].toLowerCase() + p.slice(2).replaceAll('\\', '/')
const scenarios = ['legacy', 'isolated', 'verify-failure', 'start-failure', 'ready-failure', 'missing-launcher', 'missing-serial']
for (const scenario of scenarios) {
  const base = path.join(root, scenario)
  const linuxBase = linuxPath(base)
  const write = (relative, data) => {
    const file = path.join(base, relative)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, data)
  }
  for (const dir of ['sys/kernel/config/usb_gadget/g1/os_desc', 'sys/kernel/config/usb_gadget/g1/functions', 'sys/class/udc/fake-udc', 'var/log', 'var/run', 'mock-bin']) fs.mkdirSync(path.join(base, dir), { recursive: true })
  write('dev/kmsg', '')
  write('dev/usb-ffs/adb/ep0', 'fixture')
  write('sys/kernel/config/usb_gadget/g1/UDC', '')
  write('sys/class/efuse/usid', scenario === 'missing-serial' ? '' : 'TESTSERIAL\n')
  write('proc/mounts', `none ${linuxBase}/sys/kernel/config configfs rw 0 0\nadb ${linuxBase}/dev/usb-ffs/adb functionfs rw 0 0\n`)
  write('mock-bin/pidof', '#!/bin/sh\n# Legacy test models an already-running original adbd.\nexit 0\n')
  write('mock-bin/mount', '#!/bin/sh\necho forbidden-real-mount >&2\nexit 99\n')
  write('sbin/usb_gadget_watchdog', '#!/bin/sh\nexit 0\n')
  write('usr/bin/adbd', '#!/bin/sh\necho unexpected-adbd-execution >&2\nexit 99\n')
  if (scenario !== 'legacy') {
    fs.mkdirSync(path.join(base, 'usr/lib/deskthing-evo/usb-isolation'), { recursive: true })
    if (scenario !== 'missing-launcher') write('usr/lib/deskthing-evo/usb-isolation/launch-adbd.sh', `#!/bin/sh
printf '%s\\n' "$1" >> '${linuxBase}/launcher.calls'
case "$1" in
  verify) [ '${scenario}' != verify-failure ] || exit 1;;
  start) [ '${scenario}' != start-failure ] || exit 1; : > '${linuxBase}/dev/usb-ffs/adb/ep1'; : > '${linuxBase}/dev/usb-ffs/adb/ep2';;
  ready) [ '${scenario}' != ready-failure ] || exit 1;;
  *) exit 99;;
esac
exit 0
`)
  }
  write('S49.fixture', source.replace(/\/(?:sys|usr|var|etc|proc|lib|tmp|dev|sbin)\//g, prefix => linuxBase + prefix))
}
const result = spawnSync('wsl.exe', ['-d', 'Debian', '--exec', '/bin/sh', linuxPath(path.join(__dirname, 'test_startup_fixtures.sh')), linuxPath(root)], { encoding: 'utf8', timeout: 120000 })
process.stdout.write(result.stdout || '')
process.stderr.write(result.stderr || '')
assert.equal(result.error, undefined)
assert.equal(result.status, 0, 'Startup fixture evidence: ' + root)
console.log('PASS: 7 S49 startup policy scenarios; evidence at ' + root)
