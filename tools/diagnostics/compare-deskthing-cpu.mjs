import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

// File-only comparison. This script never starts a sampler or contacts an app.
const options = {
  baseline: null, candidate: null,
  directory: path.join(path.dirname(fileURLToPath(import.meta.url)), 'output'), checkOnly: false
}
const argumentKeys = { '--before': 'baseline', '--after': 'candidate', '--directory': 'directory' }
for (let i = 2; i < process.argv.length; i++) {
  const arg = process.argv[i]
  if (arg === '--help') {
    console.log('node tools/diagnostics/compare-deskthing-cpu.mjs --before VERSION --after VERSION [--directory PATH] [--check]\nReads completed 120-second lecture/repos JSON reports from PATH (default: tools/diagnostics/output) and writes comparison JSON/Markdown there. --check validates and prints metrics without writing output. Exit 2 means missing/incomplete input; no watch or measurements are started.')
    process.exit(0)
  }
  if (arg === '--check') { options.checkOnly = true; continue }
  if (!Object.hasOwn(argumentKeys, arg) || !process.argv[i + 1]) {
    throw new Error(`Unknown or incomplete argument: ${arg}`)
  }
  options[argumentKeys[arg]] = process.argv[++i]
}
for (const key of ['baseline', 'candidate']) {
  if (!/^\d+\.\d+\.\d+$/.test(options[key])) throw new Error(`Provide --${key === 'baseline' ? 'before' : 'after'} as a version such as 0.13.54`)
}
options.directory = path.resolve(options.directory)
const phases = ['lecture', 'repos']
const sum = values => values.reduce((a, b) => a + b, 0)
const identity = row => `${row.id}/${row.createdAt}`
const finiteNonnegative = value => typeof value === 'number' && Number.isFinite(value) && value >= 0
const timestampTicks = value => {
  const match = typeof value === 'string' && value.match(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.(\d{1,7}))?(?:Z|[+-]\d{2}:\d{2})$/)
  if (!match || !Number.isFinite(Date.parse(value))) throw new Error(`Invalid process/sample timestamp: ${value}`)
  return BigInt(Date.parse(value)) * 10000n + BigInt((match[1] || '').padEnd(7, '0').slice(3))
}
const stats = values => ({
  sampleMean: sum(values) / values.length, min: Math.min(...values), max: Math.max(...values),
  first: values[0], last: values.at(-1), netChange: values.at(-1) - values[0]
})

function inputFor(version, phase) {
  const filename = `deskthing-resources-${phase}-${version.replaceAll('.', '-')}.json`
  const absolutePath = path.join(options.directory, filename)
  if (!fs.existsSync(absolutePath)) return { version, phase, filename, ready: false, reason: 'missing' }
  let report
  try { report = JSON.parse(fs.readFileSync(absolutePath, 'utf8').replace(/^\uFEFF/, '')) }
  catch { return { version, phase, filename, ready: false, reason: 'invalid-or-being-written-json' } }
  const samples = report.samples
  if (!Array.isArray(samples) || samples.length < 2 || !finiteNonnegative(samples.at(-1)?.elapsedSeconds)) {
    return { version, phase, filename, ready: false, reason: 'no-complete-sample-series' }
  }
  if (samples.at(-1).elapsedSeconds < 120) {
    return { version, phase, filename, ready: false, reason: 'measurement-not-finished', sampleCount: samples.length, lastElapsedSeconds: samples.at(-1).elapsedSeconds }
  }
  return { version, phase, filename, absolutePath, ready: true, report }
}

function analyze(input) {
  const { report, version, phase, filename } = input
  const samples = report.samples
  const processors = report.logicalProcessors
  if (!Number.isInteger(processors) || processors < 1) throw new Error(`${filename}: invalid logical processor count`)
  const durations = samples.slice(1).map(s => s.intervalSeconds)
  if (durations.some(value => !finiteNonnegative(value) || value === 0)) throw new Error(`${filename}: invalid CPU interval`)
  const duration = sum(durations)
  const machinePercent = seconds => 100 * seconds / duration / processors
  const rowsByIdentity = new Map()
  const errors = []
  const missingResidentRows = []
  let previous = new Map()
  for (let index = 0; index < samples.length; index++) {
    const sample = samples[index]
    timestampTicks(sample.at)
    if (!Array.isArray(sample.processes)) throw new Error(`${filename}: process list missing at sample ${index}`)
    const next = new Map()
    for (const row of sample.processes) {
      timestampTicks(row.createdAt)
      if (!Number.isInteger(row.id) || row.id < 1 || !finiteNonnegative(row.cpuSeconds) ||
          !finiteNonnegative(row.intervalCpuSeconds) || typeof row.group !== 'string') {
        throw new Error(`${filename}: invalid process fields at sample ${index}, PID ${row.id}`)
      }
      const key = identity(row)
      if (next.has(key)) throw new Error(`${filename}: duplicate process identity in one sample`)
      next.set(key, row)
      if (!rowsByIdentity.has(key)) rowsByIdentity.set(key, [])
      rowsByIdentity.get(key).push({ index, ...row })
      if (!finiteNonnegative(row.privateResidentMiB)) missingResidentRows.push({ index, id: row.id })
      if (index > 0) {
        const before = previous.get(key)
        const rawDelta = before ? Math.max(0, row.cpuSeconds - before.cpuSeconds)
          : timestampTicks(row.createdAt) >= timestampTicks(samples[index - 1].at) ? row.cpuSeconds : 0
        if (Math.abs(rawDelta - row.intervalCpuSeconds) > 1e-9) {
          errors.push({ index, id: row.id, expectedRawDelta: rawDelta, recordedDelta: row.intervalCpuSeconds })
        }
        if (before && row.cpuSeconds < before.cpuSeconds) throw new Error(`${filename}: decreasing CPU for one process identity`)
      }
    }
    previous = next
  }
  if (errors.length) throw new Error(`${filename}: ${errors.length} CPU delta discrepancies; refusing comparison: ${JSON.stringify(errors.slice(0, 3))}`)
  const persistent = new Set([...rowsByIdentity].filter(([, rows]) => rows.length === samples.length).map(([key]) => key))
  const cpuFor = predicate => sum(samples.slice(1).flatMap(s => s.processes.filter(predicate).map(p => p.intervalCpuSeconds)))
  const residentFor = predicate => stats(samples.map(s => sum(s.processes.filter(predicate).map(p => p.privateResidentMiB ?? 0))))
  const groups = [...new Set([...rowsByIdentity.values()].flatMap(rows => rows.map(p => p.group)))].map(group => ({
    group, cpuSecondsObserved: cpuFor(p => p.group === group),
    machineCpuPercentObserved: machinePercent(cpuFor(p => p.group === group)),
    machineCpuPercentPersistentSubset: machinePercent(cpuFor(p => p.group === group && persistent.has(identity(p)))),
    privateResidentMiB: residentFor(p => p.group === group)
  }))
  const processIdentities = [...rowsByIdentity].map(([key, rows]) => ({
    id: rows[0].id, createdAt: rows[0].createdAt, parent: rows[0].parent,
    group: rows[0].group, role: rows[0].role, sampleCount: rows.length,
    persistent: persistent.has(key), detachedBridge: rows.some(p => p.detachedBridge === true),
    firstSeenAt: samples[rows[0].index].at, lastSeenAt: samples[rows.at(-1).index].at,
    cpuSecondsObserved: sum(rows.filter(p => p.index > 0).map(p => p.intervalCpuSeconds))
  }))
  const bridgeGroups = ['Pont media', 'Pont volume']
  const bridges = bridgeGroups.map(group => {
    const identities = processIdentities.filter(p => p.group === group)
    const maxSimultaneous = Math.max(...samples.map(s => s.processes.filter(p => p.group === group).length))
    return { group, identities, maxSimultaneous,
      successiveReplacementCount: maxSimultaneous <= 1 ? Math.max(0, identities.length - 1) : null,
      detachedIdentityCount: identities.filter(p => p.detachedBridge).length }
  })
  const pidReuse = [...new Set(processIdentities.map(p => p.id))].map(id => ({
    id, createdAt: processIdentities.filter(p => p.id === id).map(p => p.createdAt)
  })).filter(p => p.createdAt.length > 1)
  const persistentCpuSeconds = cpuFor(p => persistent.has(identity(p)))
  const totalCpuSeconds = cpuFor(() => true)
  const cpuPercentWeightedFromSamples = sum(samples.slice(1).map(s => s.cpuPercent * s.intervalSeconds)) / duration
  if (!Number.isFinite(cpuPercentWeightedFromSamples) || Math.abs(cpuPercentWeightedFromSamples - machinePercent(totalCpuSeconds)) > 1e-8) {
    throw new Error(`${filename}: weighted sample CPU disagrees with verified raw deltas`)
  }
  const endpointElapsed = samples.at(-1).elapsedSeconds - samples[0].elapsedSeconds
  const warnings = []
  if (bridges.some(b => b.successiveReplacementCount > 0)) warnings.push('Media/volume bridge identities changed during this phase; the all-samples persistent subset omits their partial lifetimes.')
  if (bridges.some(b => b.maxSimultaneous > 1)) warnings.push('Multiple bridges of one kind were visible simultaneously.')
  if (bridges.some(b => b.detachedIdentityCount > 0)) warnings.push('A detached bridge was observed.')
  if (missingResidentRows.length) warnings.push('Some private resident RAM values are unavailable; RAM sums omit those rows.')
  if (Math.abs(duration - endpointElapsed) / duration > 0.01) warnings.push('CPU sampling and timestamp collection spans differ by more than1%; collection overhead increases timing uncertainty.')
  return {
    version, phase, filename, sampleCount: samples.length, logicalProcessors: processors,
    firstSampleAt: samples[0].at, lastSampleAt: samples.at(-1).at,
    weightedIntervalSeconds: duration, elapsedEndpointDifferenceSeconds: endpointElapsed,
    cpuSecondsObserved: totalCpuSeconds, machineCpuPercentObserved: machinePercent(totalCpuSeconds),
    privateResidentMiB: residentFor(() => true),
    persistentSubset: { processCount: persistent.size, cpuSecondsObserved: persistentCpuSeconds, machineCpuPercentObserved: machinePercent(persistentCpuSeconds) },
    partialLifetimes: { identityCount: processIdentities.length - persistent.size, cpuSecondsObserved: totalCpuSeconds - persistentCpuSeconds },
    groups, bridges, pidReuse, processIdentities, warnings,
    validation: { rawCpuDeltasMatch: true, weightedSampleCpuMatches: true, unavailableResidentRows: missingResidentRows.length }
  }
}

const inputs = [options.baseline, options.candidate].flatMap(version => phases.map(phase => inputFor(version, phase)))
const notReady = inputs.filter(i => !i.ready)
if (notReady.length) {
  console.log(JSON.stringify({ ready: false, inputs: notReady, written: false }, null, 2))
  process.exit(2)
}
const baseline = inputs.slice(0, 2).map(analyze)
const candidate = inputs.slice(2).map(analyze)
for (let i = 0; i < phases.length; i++) {
  if (baseline[i].logicalProcessors !== candidate[i].logicalProcessors) throw new Error('Processor count differs; refusing a direct same-machine comparison')
}
const comparisons = phases.map((phase, index) => {
  const before = baseline[index], after = candidate[index]
  const beforeCpu = before.machineCpuPercentObserved, afterCpu = after.machineCpuPercentObserved
  const groupNames = [...new Set([...before.groups, ...after.groups].map(g => g.group))]
  return {
    phase, baselineCpuPercent: beforeCpu, candidateCpuPercent: afterCpu,
    reductionFactorObserved: afterCpu > 0 ? beforeCpu / afterCpu : null,
    cpuReductionPercentObserved: beforeCpu > 0 ? 100 * (1 - afterCpu / beforeCpu) : null,
    targetThirdCpuPercent: beforeCpu / 3, meetsThirdTargetObserved: afterCpu <= beforeCpu / 3,
    groups: groupNames.map(group => ({
      group, baselineCpuPercent: before.groups.find(g => g.group === group)?.machineCpuPercentObserved ?? 0,
      candidateCpuPercent: after.groups.find(g => g.group === group)?.machineCpuPercentObserved ?? 0
    }))
  }
})
if (options.checkOnly) {
  console.log(JSON.stringify({ ready: true, written: false, baselineVersion: options.baseline, candidateVersion: options.candidate, comparisons }, null, 2))
  process.exit(0)
}
const result = {
  createdAt: new Date().toISOString(), baselineVersion: options.baseline, candidateVersion: options.candidate,
  methods: {
    cpu: '100 * sum(process intervalCpuSeconds, samples1..last) / sum(intervalSeconds, samples1..last) / logicalProcessors. Every recorded delta is checked against raw cpuSeconds using PID plus creation time.',
    total: 'All observed identities are included, including newly created processes and successive media-bridge lifetimes. Persistent-subset CPU is supplementary and never used for the reduction target.',
    memory: 'Arithmetic mean of private resident snapshot sums; missing values are identified. RAM is supplementary, not the optimization target.'
  },
  baseline, candidate, comparisons,
  bothPhasesMeetThirdTargetObserved: comparisons.every(p => p.meetsThirdTargetObserved),
  conditions: 'Comparison expects the same parent-run120s playback/pause protocol, hidden PC window, connected DeskThing and same open players. Resource reports cannot prove these conditions or functional correctness.',
  limitations: [
    'Short-lived processes and their CPU between snapshots may be missed. Replacing transient shells with persistent helpers changes how completely their cost is captured; compare the observed totals conservatively.',
    'A baseline or candidate bridge replacement loses CPU consumed after the last sample and before exit. Lifetime accounting avoids falsely excluding the entire bridge but cannot recover missing data.',
    'One pair of short phases is not a controlled repeated performance study; CPU reduction ratios are observed values, not a causal guarantee.',
    'Sampling is not instantaneous. Collection time, startup/JIT activity and other system load can affect short-window values.',
    'Matching the numeric CPU target does not prove preserved playback, seeking, source switching, artwork or volume; those require separate functional validation.',
    'Two minutes per phase do not establish a memory leak or its absence.'
  ]
}
const outputBase = path.join(options.directory, `deskthing-cpu-comparison-${options.candidate}`)
const number = value => value.toFixed(2).replace('.', ',')
const phaseName = phase => phase === 'lecture' ? 'Lecture' : 'Pause / repos'
const markdown = [
  `# CPU DeskThing Evo ${options.baseline} → ${options.candidate}`,
  '',
  'Comparaison des fichiers enregistrés, sans nouvelle mesure. Les chiffres ci-dessous portent sur le CPU total observé, tous processus et ponts successifs inclus, normalisé sur les processeurs logiques du PC.',
  '',
  `| Phase | CPU ${options.baseline} | CPU ${options.candidate} | Division observée | Seuil pour ÷3 | Seuil atteint dans ces relevés |`,
  '|---|---:|---:|---:|---:|---|',
  ...comparisons.map(p => `| ${phaseName(p.phase)} | ${number(p.baselineCpuPercent)} % | ${number(p.candidateCpuPercent)} % | ${p.reductionFactorObserved === null ? 'Non calculable' : '÷' + number(p.reductionFactorObserved)} | ${number(p.targetThirdCpuPercent)} % | ${p.meetsThirdTargetObserved ? 'Oui' : 'Non'} |`),
  '',
  'Moyennes pondérées par la durée des intervalles. Les deltas sont contrôlés contre le temps CPU brut et les identités PID/date de création. Les valeurs du sous-ensemble présent pendant tous les relevés ne servent pas au calcul du gain.',
  '',
  '| Groupe | Lecture avant | Lecture après | Pause avant | Pause après |',
  '|---|---:|---:|---:|---:|',
  ...[...new Set(comparisons.flatMap(p => p.groups.map(g => g.group)))].map(group => {
    const play = comparisons[0].groups.find(g => g.group === group), idle = comparisons[1].groups.find(g => g.group === group)
    return `| ${group} | ${number(play?.baselineCpuPercent ?? 0)} % | ${number(play?.candidateCpuPercent ?? 0)} % | ${number(idle?.baselineCpuPercent ?? 0)} % | ${number(idle?.candidateCpuPercent ?? 0)} % |`
  }),
  '',
  '| Version / phase | Relevés | Durée CPU pondérée | Identités du pont média | Maximum simultané média / volume | Ponts détachés observés | RAM privée moyenne / pic |',
  '|---|---:|---:|---:|---:|---:|---:|',
  ...[...baseline, ...candidate].map(p => {
    const media = p.bridges.find(b => b.group === 'Pont media'), volume = p.bridges.find(b => b.group === 'Pont volume')
    return `| ${p.version} — ${phaseName(p.phase)} | ${p.sampleCount} | ${number(p.weightedIntervalSeconds)} s | ${media.identities.length} | ${media.maxSimultaneous} / ${volume.maxSimultaneous} | ${sum(p.bridges.map(b => b.detachedIdentityCount))} | ${number(p.privateResidentMiB.sampleMean)} / ${number(p.privateResidentMiB.max)} MiB |`
  }),
  '',
  ...[...baseline, ...candidate].flatMap(p => p.bridges.filter(b => b.identities.length > 1).map(b =>
    `${p.version}, ${phaseName(p.phase)} : ${b.group}, identités ${b.identities.map(i => `${i.id} (créé ${i.createdAt}, ${i.sampleCount} relevés)`).join(' ; ')}. Tous leurs deltas disponibles sont inclus.`)),
  '',
  'Les processus créés et terminés entre les relevés peuvent manquer. Le passage de contrôles temporaires à un helper persistant modifie aussi la proportion du coût capturée. Les ratios représentent donc cette observation, sans garantir à eux seuls un gain causal.',
  '',
  'Le même protocole de lecture/pause, les mêmes lecteurs ouverts et les validations fonctionnelles doivent être confirmés séparément. Les fichiers de ressources ne prouvent pas le bon fonctionnement de la progression, des changements de lecteur, des images ou du volume.',
  '',
  ...[...baseline, ...candidate].filter(p => p.warnings.length).map(p => `Réserves ${p.version}, ${phaseName(p.phase)} : ${p.warnings.join(' ')}`),
  '',
  `Sources : ${inputs.map(i => i.filename).join(' ; ')}. Détails par processus : ${path.basename(outputBase)}.json.`,
  ''
].join('\n')
fs.writeFileSync(outputBase + '.json', JSON.stringify(result, null, 2) + '\n')
fs.writeFileSync(outputBase + '.md', markdown)
console.log(JSON.stringify({ ready: true, written: true, json: outputBase + '.json', markdown: outputBase + '.md', comparisons, bothPhasesMeetThirdTargetObserved: result.bothPhasesMeetThirdTargetObserved }, null, 2))
