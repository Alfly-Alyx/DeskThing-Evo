'use strict'
// Synthetic local filesystem only. The copied coordinator uses mocked block
// devices, mounts, slot engine and identities. No device, USB or real mount call.
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const assert = require('node:assert/strict')
const { spawnSync } = require('node:child_process')
const repo = path.resolve(__dirname, '../..')
const bundle = path.join(repo, 'DeskThingServer/resources/scripts/usb_isolation')
const original = fs.readFileSync(path.join(bundle, 'install.sh'), 'utf8')
const out = path.join(__dirname, 'out')
fs.mkdirSync(out, { recursive: true })
const directory = fs.mkdtempSync(path.join(out, 'dual-slot-fixtures-'))
const linuxPath = p => '/mnt/' + p[0].toLowerCase() + p.slice(2).replaceAll('\\', '/')
const linuxDirectory = linuxPath(directory)
const hash = contents => crypto.createHash('sha256').update(contents).digest('hex')
const allCases = [
  'cycle-a', 'cycle-b', 'bad-active', 'bad-inactive', 'bad-engine', 'wrong-root',
  'same-devices', 'already-mounted', 'already-rw', 'journal-change', 'second-failure',
  'rollback-failure', 'readonly-failure', 'unmount-failure-once', 'unmount-failure',
  'attestation-failure', 'partial-existing', 'verify-failure', 'restore-second-failure',
  'early-root-remount-failure', 'engine-uncertain-failure', 'stage-symlink',
  'attestation-sync-failure', 'payload-read-failure', 'nonpersistent-backup', 'readonly-backup'
]
const requestedCases = process.argv.slice(2)
assert(requestedCases.every(name => allCases.includes(name)), 'unknown fixture scenario')
const cases = requestedCases.length ? requestedCases : allCases
for (const scenario of cases) {
  const base = path.join(directory, scenario)
  const linuxBase = linuxPath(base)
  const write = (relative, contents) => {
    const file = path.join(base, relative)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, contents)
  }
  const active = scenario === 'cycle-b' ? 'system_b' : 'system_a'
  const inactive = active === 'system_a' ? 'system_b' : 'system_a'
  for (const dir of ['tmp', 'var/run', 'mock-bin', 'slot-state/system_a', 'slot-state/system_b', 'backing/usr/bin', 'backing/etc/init.d']) fs.mkdirSync(path.join(base, dir), { recursive: true })
  write('dev/system_a', 'synthetic block A')
  write('dev/system_b', 'synthetic block B')
  write('dev/settings', 'synthetic persistent settings block')
  write('dev/not-a-system-slot', 'unknown synthetic root')
  write('usr/bin/adbd', 'reviewed synthetic adbd')
  write('backing/usr/bin/adbd', 'reviewed synthetic adbd')
  write('etc/init.d/S49usbgadget', 'active original startup\n')
  write('backing/etc/init.d/S49usbgadget', 'inactive original startup\n')
  write('slot-state/' + active + '/original', 'active original startup\n')
  write('slot-state/' + inactive + '/original', 'inactive original startup\n')
  write('proc/mounts', `${linuxBase}/dev/root / ext4 ${scenario === 'already-rw' ? 'rw' : 'ro'},relatime 0 0\n` +
    `${linuxBase}/dev/settings ${linuxBase}/var/lib ${scenario === 'nonpersistent-backup' ? 'tmpfs' : 'ext4'} ${scenario === 'readonly-backup' ? 'ro' : 'rw'},relatime 0 0\n` +
    (scenario === 'already-mounted' ? `${linuxBase}/dev/${inactive} /elsewhere ext4 ro 0 0\n` : ''))
  const stage = 'tmp/evo-usb-isolation-fixture'
  const engine = `#!/bin/sh
set -u
operation=$1
selected_root=$2
slot=$3
stage=$4
fixture=$EVO_TEST_FIXTURE
state="$fixture/slot-state/$slot"
root=$selected_root
if [ "$root" = / ]; then root=$fixture; fi
printf '%s:%s\\n' "$operation" "$slot" >> "$fixture/events"
if [ "$operation" = check ] || [ "$operation" = check-restore ]; then
  [ ! -e "$state/bad" ] || exit 12
  if [ "$operation" = check-restore ]; then
    if [ -e "$state/managed" ]; then echo EVO_USB_ISOLATION_SUPPORTED; else echo EVO_USB_ISOLATION_ALREADY_RESTORED; fi
  elif [ -e "$state/managed" ]; then echo EVO_USB_ISOLATION_ALREADY_INSTALLED
  else echo EVO_USB_ISOLATION_SUPPORTED; fi
  exit 0
fi
if [ "$operation" = verify ]; then
  [ ! -e "$state/fail-verify" ] || exit 1
  [ -e "$state/managed" ] || exit 10
  echo EVO_USB_ISOLATION_ALREADY_INSTALLED; exit 0
fi
if [ "$operation" = install ]; then
  if [ -e "$state/fail-install-once" ] && [ ! -e "$state/install-failed" ]; then : > "$state/install-failed"; exit 1; fi
  if [ -e "$state/managed" ]; then echo EVO_USB_ISOLATION_ALREADY_INSTALLED; exit 0; fi
  cp "$stage/S49usbgadget" "$root/etc/init.d/S49usbgadget" || exit 74
  : > "$state/managed"
  if [ -e "$state/fail-uncertain-once" ] && [ ! -e "$state/uncertain-fired" ]; then : > "$state/uncertain-fired"; exit 74; fi
  echo EVO_USB_ISOLATION_INSTALLED; exit 0
fi
if [ "$operation" = restore ]; then
  if [ -e "$state/fail-restore" ]; then exit 74; fi
  if [ -e "$state/fail-restore-once" ] && [ ! -e "$state/restore-failed" ]; then : > "$state/restore-failed"; exit 1; fi
  if [ ! -e "$state/managed" ]; then echo EVO_USB_ISOLATION_ALREADY_RESTORED; exit 0; fi
  cp "$state/original" "$root/etc/init.d/S49usbgadget" || exit 74
  rm "$state/managed" || exit 74
  echo EVO_USB_ISOLATION_RESTORED; exit 0
fi
exit 97
`
  write(stage + '/install-slot.sh', engine)
  let redirected = original.replace(/^ENGINE_HASH=.*$/m, 'ENGINE_HASH=' + hash(engine))
  redirected = redirected.replace('PATH=/usr/sbin:/usr/bin:/sbin:/bin', 'PATH=__MOCK_PATH__')
  redirected = redirected.replace(/\/(?:dev|sys|usr|var|etc|proc|lib|tmp)\//g, prefix => linuxBase + prefix)
  redirected = redirected.replaceAll('$INACTIVE_ROOT' + linuxBase, '$INACTIVE_ROOT')
  redirected = redirected.replace('PATH=__MOCK_PATH__', 'PATH=' + linuxBase + '/mock-bin:/usr/bin:/bin')
  assert.equal((redirected.match(/\[ -b /g) || []).length, 5, 'fixture block-test rewrite must stay explicit')
  redirected = redirected.replaceAll('[ -b ', '[ -f ')
  write(stage + '/install.sh', redirected)
  for (const name of ['launch-adbd.sh', 'libevo_ffs_descriptor.so', 'profile', 'manifest.sha256']) write(stage + '/' + name, fs.readFileSync(path.join(bundle, name)))
  write(stage + '/S49usbgadget', 'new private startup\n')
  write('mock-bin/id', '#!/bin/sh\necho 0\n')
  write('mock-bin/stat', '#!/bin/sh\necho 0\n')
  write('mock-bin/sync', `#!/bin/sh
printf 'sync\\n' >> "$EVO_TEST_FIXTURE/events"
if [ -e "$EVO_TEST_FIXTURE/fail-attestation-sync" ] && [ -f "$EVO_TEST_FIXTURE/var/lib/deskthing-evo/usb-isolation-state/both-slots" ] && [ ! -e "$EVO_TEST_FIXTURE/attestation-sync-fired" ]; then
  : > "$EVO_TEST_FIXTURE/attestation-sync-fired"
  exit 77
fi
exit 0
`)
  write('mock-bin/sha256sum', `#!/bin/sh
if [ -e "$EVO_TEST_FIXTURE/fail-payload-read" ] && [ "$1" = "$EVO_TEST_FIXTURE/tmp/evo-usb-isolation-fixture/profile" ]; then exit 77; fi
exec /usr/bin/sha256sum "$@"
`)
  write('mock-bin/mount', `#!/bin/sh
set -u
fixture=$EVO_TEST_FIXTURE
printf 'mount:%s\\n' "$*" >> "$fixture/events"
if [ "$1" = -t ]; then
  options=$4; device=$5; target=$6
  case "$target" in "$fixture"/tmp/evo-usb-isolation-system-*) ;; *) exit 95;; esac
  [ "$device" = "$fixture/dev/${inactive}" ] || exit 96
  ln -s "$fixture/backing/usr" "$target/usr" || exit 1
  ln -s "$fixture/backing/etc" "$target/etc" || exit 1
  printf '%s %s ext4 %s 0 0\\n' "$device" "$target" "$options" >> "$fixture/proc/mounts"
  if [ "$options" = rw ] && [ -e "$fixture/journal-change" ]; then printf 'changed by replay\\n' > "$fixture/backing/etc/init.d/S49usbgadget"; fi
  exit 0
fi
[ "$1" = -o ] || exit 94
options=$2; target=$3
if [ "$options" = remount,rw ] && [ "$target" = / ] && [ -e "$fixture/fail-root-rw" ]; then exit 77; fi
if [ "$options" = remount,ro ] && [ "$target" = / ] && [ -e "$fixture/fail-root-ro" ]; then exit 77; fi
flags=rw; [ "$options" != remount,ro ] || flags=ro
awk -v p="$target" -v f="$flags" '{if ($2==p) $4=f; print}' "$fixture/proc/mounts" > "$fixture/proc/mounts.next" || exit 1
/bin/mv "$fixture/proc/mounts.next" "$fixture/proc/mounts"
`)
  write('mock-bin/umount', `#!/bin/sh
set -u
fixture=$EVO_TEST_FIXTURE
target=$1
printf 'umount:%s\\n' "$target" >> "$fixture/events"
case "$target" in "$fixture"/tmp/evo-usb-isolation-system-*) ;; *) exit 95;; esac
if grep -q '^install:' "$fixture/events" && [ -e "$fixture/fail-unmount" ]; then exit 77; fi
if grep -q '^install:' "$fixture/events" && [ -e "$fixture/fail-unmount-once" ] && [ ! -e "$fixture/unmount-failed" ]; then : > "$fixture/unmount-failed"; exit 77; fi
awk -v p="$target" '$2 != p {print}' "$fixture/proc/mounts" > "$fixture/proc/mounts.next" || exit 1
/bin/mv "$fixture/proc/mounts.next" "$fixture/proc/mounts" || exit 1
rm "$target/usr" "$target/etc"
`)
  write('mock-bin/mv', `#!/bin/sh
if [ -e "$EVO_TEST_FIXTURE/fail-attestation" ] && [ "$2" = "$EVO_TEST_FIXTURE/var/lib/deskthing-evo/usb-isolation-state/both-slots" ]; then exit 77; fi
exec /bin/mv "$@"
`)
  if (scenario === 'bad-active') write('slot-state/' + active + '/bad', '')
  if (scenario === 'bad-inactive') write('slot-state/' + inactive + '/bad', '')
  if (scenario === 'bad-engine') write(stage + '/install-slot.sh', engine + '\n# tampered\n')
  if (scenario === 'journal-change') write('journal-change', '')
  if (['second-failure', 'rollback-failure'].includes(scenario)) write('slot-state/' + active + '/fail-install-once', '')
  if (scenario === 'rollback-failure') write('slot-state/' + inactive + '/fail-restore', '')
  if (scenario === 'readonly-failure') write('fail-root-ro', '')
  if (scenario === 'unmount-failure') write('fail-unmount', '')
  if (scenario === 'unmount-failure-once') write('fail-unmount-once', '')
  if (scenario === 'attestation-failure') write('fail-attestation', '')
  if (scenario === 'attestation-sync-failure') write('fail-attestation-sync', '')
  if (scenario === 'payload-read-failure') write('fail-payload-read', '')
  if (scenario === 'early-root-remount-failure') write('fail-root-rw', '')
  if (scenario === 'engine-uncertain-failure') write('slot-state/' + active + '/fail-uncertain-once', '')
  if (scenario === 'verify-failure') write('slot-state/' + inactive + '/fail-verify', '')
  if (scenario === 'partial-existing') {
    write('slot-state/' + inactive + '/managed', '')
    write('backing/etc/init.d/S49usbgadget', 'new private startup\n')
    write('slot-state/' + active + '/fail-install-once', '')
  }
  if (scenario === 'restore-second-failure') write('slot-state/' + active + '/fail-restore-once', '')
  write('active-slot', active)
}
const runner = `#!/bin/sh
set -eu
fixture_parent='${linuxDirectory}'
for scenario in ${cases.join(' ')}; do
  EVO_TEST_FIXTURE="$fixture_parent/$scenario"
  export EVO_TEST_FIXTURE
  chmod 755 "$EVO_TEST_FIXTURE/mock-bin/"*
  active=$(cat "$EVO_TEST_FIXTURE/active-slot")
  case "$scenario" in
    wrong-root) ln -s "$EVO_TEST_FIXTURE/dev/not-a-system-slot" "$EVO_TEST_FIXTURE/dev/root";;
    same-devices) rm "$EVO_TEST_FIXTURE/dev/system_b"; ln -s "$EVO_TEST_FIXTURE/dev/system_a" "$EVO_TEST_FIXTURE/dev/system_b"; ln -s "$EVO_TEST_FIXTURE/dev/$active" "$EVO_TEST_FIXTURE/dev/root";;
    *) ln -s "$EVO_TEST_FIXTURE/dev/$active" "$EVO_TEST_FIXTURE/dev/root";;
  esac
  stage="$EVO_TEST_FIXTURE/tmp/evo-usb-isolation-fixture"
  if [ "$scenario" = stage-symlink ]; then ln -s "$stage" "$EVO_TEST_FIXTURE/tmp/evo-usb-isolation-alias"; stage="$EVO_TEST_FIXTURE/tmp/evo-usb-isolation-alias"; fi
  run() {
    label=$1; operation=$2
    if /bin/sh "$stage/install.sh" "$operation" "$stage" > "$EVO_TEST_FIXTURE/$label.stdout" 2> "$EVO_TEST_FIXTURE/$label.stderr"; then code=0; else code=$?; fi
    printf '%s:%s:%s\\n' "$scenario" "$label" "$code"
  }
  case "$scenario" in
    cycle-a|cycle-b)
      run check check
      run install install
      cp "$EVO_TEST_FIXTURE/var/lib/deskthing-evo/usb-isolation-state/both-slots" "$EVO_TEST_FIXTURE/attestation-result"
      run repeat install
      run restore restore
      run restore-repeat restore
      ;;
    restore-second-failure) run initial install; run restore restore;;
    *) run install install;;
  esac
done
`
const runnerPath = path.join(directory, 'run.sh')
fs.writeFileSync(runnerPath, runner)
const result = spawnSync('wsl.exe', ['-d', 'Debian', '--exec', '/bin/sh', linuxPath(runnerPath)], { encoding: 'utf8', timeout: 180000 })
process.stdout.write(result.stdout || '')
process.stderr.write(result.stderr || '')
assert.equal(result.error, undefined)
assert.equal(result.status, 0, `Fixture runner failed; evidence: ${directory}`)
const results = new Map((result.stdout || '').trim().split(/\r?\n/).map(line => {
  const [scenario, action, code] = line.split(':')
  return [scenario + ':' + action, Number(code)]
}))
const read = (scenario, name) => fs.readFileSync(path.join(directory, scenario, name), 'utf8')
const exists = (scenario, name) => fs.existsSync(path.join(directory, scenario, name))
const assertCode = (scenario, action, code) => assert.equal(results.get(scenario + ':' + action), code, `${scenario}:${action}; ${read(scenario, action + '.stderr')}`)
for (const scenario of cases) {
  const active = scenario === 'cycle-b' ? 'system_b' : 'system_a'
  const inactive = active === 'system_a' ? 'system_b' : 'system_a'
  if (scenario.startsWith('cycle-')) {
    for (const action of ['check', 'install', 'repeat', 'restore', 'restore-repeat']) assertCode(scenario, action, 0)
    assert.match(read(scenario, 'check.stdout'), /^EVO_USB_ISOLATION_SUPPORTED\n$/)
    assert.match(read(scenario, 'repeat.stdout'), /^EVO_USB_ISOLATION_ALREADY_INSTALLED\n$/)
    const attestation = read(scenario, 'attestation-result')
    assert.equal(attestation.trim().split('\n').length, 6)
    assert.match(attestation, /^deskthing-evo-ffs-msos-v1\nsystem_a=[a-f0-9]{64}\nsystem_b=[a-f0-9]{64}\nmanifest=[a-f0-9]{64}\nengine=[a-f0-9]{64}\ninstaller=[a-f0-9]{64}\n$/)
    assert.equal(exists(scenario, 'var/lib/deskthing-evo/usb-isolation-state/both-slots'), false)
  } else if (['bad-active', 'bad-inactive', 'wrong-root', 'same-devices', 'already-mounted', 'already-rw', 'nonpersistent-backup', 'readonly-backup'].includes(scenario)) {
    assertCode(scenario, 'install', 12)
  } else if (['rollback-failure', 'readonly-failure', 'unmount-failure'].includes(scenario)) {
    assertCode(scenario, 'install', 74)
    assert.match(read(scenario, 'install.stderr'), /RECOVERY_REQUIRED/)
  } else if (scenario === 'restore-second-failure') {
    assertCode(scenario, 'initial', 0)
    assertCode(scenario, 'restore', 1)
    assert.equal(exists(scenario, 'slot-state/system_a/managed'), true)
    assert.equal(exists(scenario, 'slot-state/system_b/managed'), true)
    assert.equal(exists(scenario, 'var/lib/deskthing-evo/usb-isolation-state/both-slots'), true)
  } else assertCode(scenario, 'install', 1)

  if (exists(scenario, 'events')) {
    const events = read(scenario, 'events').split('\n')
    const firstWrite = events.findIndex(x => x === `install:${inactive}` || x === `install:${active}`)
    if (firstWrite >= 0) {
      assert(events.indexOf(`check:${active}`) < firstWrite, scenario + ': active preflight before first write')
      assert(events.indexOf(`check:${inactive}`) < firstWrite, scenario + ': inactive preflight before first write')
    }
    if (['bad-active', 'bad-inactive', 'journal-change', 'early-root-remount-failure'].includes(scenario)) assert.equal(firstWrite, -1)
    if (scenario === 'second-failure') assert(events.indexOf(`restore:${inactive}`) > events.indexOf(`install:${active}`))
    if (scenario === 'partial-existing') {
      assert(!events.includes(`restore:${inactive}`), 'an existing managed slot must not be rolled back')
      assert.equal(exists(scenario, 'slot-state/' + inactive + '/managed'), true)
    }
    assert(!events.some(x => /(?:kill|adb |reboot|usb_gadget|bootenv)/.test(x)), 'no USB, ADB or boot actions')
  }
  if (!['already-rw', 'readonly-failure'].includes(scenario)) assert.match(read(scenario, 'proc/mounts'), / \/ ext4 ro(?:,| )/)
  if (!['already-mounted', 'unmount-failure'].includes(scenario)) assert.equal(read(scenario, 'proc/mounts').trim().split('\n').length, 2, scenario + ': inactive mount released')
  assert.equal(exists(scenario, 'var/run/deskthing-evo-usb-isolation-dual.lock'), false, scenario + ': lock released')
  if (!['restore-second-failure'].includes(scenario)) assert.equal(exists(scenario, 'var/lib/deskthing-evo/usb-isolation-state/both-slots'), false, scenario + ': failure cannot attest completion')
  if (['second-failure', 'attestation-failure', 'attestation-sync-failure', 'verify-failure', 'engine-uncertain-failure', 'unmount-failure-once'].includes(scenario)) {
    assert.equal(exists(scenario, 'slot-state/system_a/managed'), false, scenario + ': active rollback')
    assert.equal(exists(scenario, 'slot-state/system_b/managed'), false, scenario + ': inactive rollback')
  }
}
assert.equal(fs.readFileSync(path.join(bundle, 'install.sh'), 'utf8'), original, 'production source unchanged by fixtures')
console.log(`PASS: ${cases.length} synthetic dual-slot coordinator scenarios; evidence retained at ${directory}`)
