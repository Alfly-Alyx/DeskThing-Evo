import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, readdirSync, unlinkSync, rmdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

const script = fileURLToPath(new URL('./compare-deskthing-cpu.mjs', import.meta.url))
const timestamp = seconds => new Date(Date.UTC(2026, 0, 1) + seconds * 1000).toISOString()
function report(delta = 6, processors = 8) {
  return { logicalProcessors: processors, samples: [0, 60, 120].map((seconds, index) => ({
    at: timestamp(seconds), elapsedSeconds: seconds, intervalSeconds: index ? 60 : 0,
    cpuPercent: index ? 100 * delta / 60 / processors : null,
    processes: [{ id: 100, createdAt: timestamp(-60), group: 'Pont media', role: 'media',
      cpuSeconds: 10 + index * delta, intervalCpuSeconds: index ? delta : 0, privateResidentMiB: 50 }]
  })) }
}
function fixture(t) {
  const directory = mkdtempSync(join(tmpdir(), 'deskthing-cpu-test-'))
  // These are only the explicitly created regular files in this unique fixture.
  t.after(() => { for (const name of readdirSync(directory)) unlinkSync(join(directory, name)); rmdirSync(directory) })
  const put = (version, phase, value) => writeFileSync(join(directory, `deskthing-resources-${phase}-${version.replaceAll('.', '-')}.json`), JSON.stringify(value))
  for (const phase of ['lecture', 'repos']) { put('0.13.54', phase, report()); put('0.13.57', phase, report(2)) }
  const run = (...args) => spawnSync(process.execPath, [script, '--before', '0.13.54', '--after', '0.13.57', '--directory', directory, ...args], { encoding: 'utf8', timeout: 5000, windowsHide: true })
  return { directory, put, run }
}

test('comparison verifies weighted CPU, the threefold target and read-only check mode', t => {
  const f = fixture(t), result = f.run('--check')
  assert.equal(result.status, 0, result.stderr)
  const data = JSON.parse(result.stdout)
  assert.equal(data.written, false)
  assert.equal(data.comparisons.length, 2)
  for (const row of data.comparisons) {
    assert.equal(row.baselineCpuPercent, 1.25)
    assert.equal(row.reductionFactorObserved, 3)
    assert.equal(row.meetsThirdTargetObserved, true)
  }
  assert.equal(readdirSync(f.directory).length, 4)
})

test('bridge replacements and reused PIDs contribute their full observed CPU', t => {
  const f = fixture(t), candidate = report(2)
  for (const sample of candidate.samples.slice(1)) {
    sample.processes[0].createdAt = timestamp(30)
    sample.processes[0].cpuSeconds -= 10
  }
  f.put('0.13.57', 'lecture', candidate)
  const result = f.run()
  assert.equal(result.status, 0, result.stderr)
  const data = JSON.parse(readFileSync(join(f.directory, 'deskthing-cpu-comparison-0.13.57.json'), 'utf8'))
  const phase = data.candidate[0]
  assert.equal(phase.cpuSecondsObserved, 4)
  assert.equal(phase.persistentSubset.cpuSecondsObserved, 0)
  assert.equal(phase.partialLifetimes.cpuSecondsObserved, 4)
  assert.equal(phase.bridges[0].successiveReplacementCount, 1)
  assert.equal(phase.pidReuse.length, 1)
  assert.equal(data.comparisons[0].reductionFactorObserved, 3)
})

for (const [name, mutate, message] of [
  ['tampered CPU delta', value => { value.samples[1].processes[0].intervalCpuSeconds += 1 }, /CPU delta discrepancies/],
  ['tampered aggregate CPU', value => { value.samples[1].cpuPercent += 1 }, /weighted sample CPU disagrees/],
  ['different processor count', value => { value.logicalProcessors = 4; for (const sample of value.samples.slice(1)) sample.cpuPercent *= 2 }, /Processor count differs/],
  ['duplicate process identity', value => { value.samples[1].processes.push({ ...value.samples[1].processes[0] }) }, /duplicate process identity/],
  ['decreasing process CPU', value => { value.samples[1].processes[0].cpuSeconds = 1; value.samples[1].processes[0].intervalCpuSeconds = 0 }, /decreasing CPU/]
]) {
  test(`comparison refuses ${name} without producing a result`, t => {
    const f = fixture(t), value = report(2)
    mutate(value); f.put('0.13.57', 'lecture', value)
    const result = f.run()
    assert.equal(result.status, 1)
    assert.match(result.stderr, message)
    assert.equal(readdirSync(f.directory).length, 4)
  })
}

test('unfinished and missing measurements return unavailable, never a gain', t => {
  const f = fixture(t), value = report(2)
  value.samples.at(-1).elapsedSeconds = 119
  f.put('0.13.57', 'lecture', value)
  unlinkSync(join(f.directory, 'deskthing-resources-repos-0-13-57.json'))
  const result = f.run()
  assert.equal(result.status, 2, result.stderr)
  const data = JSON.parse(result.stdout)
  assert.equal(data.ready, false)
  assert.equal(data.written, false)
  assert.deepEqual(data.inputs.map(row => row.reason), ['measurement-not-finished', 'missing'])
  assert.equal(readdirSync(f.directory).length, 3)
})
