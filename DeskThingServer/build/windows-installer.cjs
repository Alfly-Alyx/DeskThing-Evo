// Keep NSIS include paths short when pnpm's dependency layout exceeds MAX_PATH.
// This only packages an installer: it never installs the app or publishes it.
'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const fsp = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const util = require('node:util')
const { createRequire } = require('node:module')
const { spawn } = require('node:child_process')

const PROJECT_DIR = path.resolve(__dirname, '..')

function parseOptions(args) {
  if (!args.length) return {}
  assert.equal(
    args.length,
    2,
    'Usage: node build/windows-installer.cjs [--prepackaged <directory>]'
  )
  assert.equal(args[0], '--prepackaged', 'Only --prepackaged is accepted; publishing is disabled')
  assert.ok(args[1] && !/[\0\r\n]/.test(args[1]), 'Invalid prepackaged directory')
  const prepackaged = path.resolve(PROJECT_DIR, args[1])
  assert.ok(fs.statSync(prepackaged).isDirectory(), 'Prepackaged directory does not exist')
  return { prepackaged }
}

async function prepareShortResources() {
  // Resolving from this exact electron-builder avoids modifying a different,
  // hoisted app-builder-lib instance in a pnpm installation.
  const builderEntry = require.resolve('electron-builder')
  const requireBuilder = createRequire(builderEntry)
  const managerPath = requireBuilder.resolve('app-builder-lib/out/util/pathManager')
  const pathManager = require(managerPath)
  const templatesSource = pathManager.getTemplatePath('')
  const vendorSource = pathManager.getVendorPath()
  const temporaryDirectory = await fsp.mkdtemp(path.join(os.tmpdir(), 'evo-build-'))
  const templatesDirectory = path.join(temporaryDirectory, 'templates')
  const vendorDirectory = path.join(temporaryDirectory, 'vendor')
  await fsp.cp(templatesSource, templatesDirectory, { recursive: true, dereference: true })
  const vendorPresent = fs.existsSync(vendorSource)
  if (vendorPresent)
    await fsp.cp(vendorSource, vendorDirectory, { recursive: true, dereference: true })
  else
    // Some app-builder-lib versions no longer ship vendor files. Keep its
    // missing-file behavior rather than substituting files from another version.
    await fsp.mkdir(vendorDirectory)
  const requiredInclude = path.join(templatesDirectory, 'nsis', 'include', 'StdUtils.nsh')
  assert.ok(fs.statSync(requiredInclude).isFile(), 'NSIS template set is incomplete')
  assert.ok(requiredInclude.length < 240, 'The temporary directory is still too long for NSIS')

  // These exports must change BEFORE loading electron-builder/app-builder-lib:
  // nsisUtil snapshots getTemplatePath("nsis") at module initialization.
  pathManager.getTemplatePath = (file = '') => path.join(templatesDirectory, file)
  pathManager.getVendorPath = (file = '') => path.join(vendorDirectory, file)
  return {
    builderEntry,
    requireBuilder,
    temporaryDirectory,
    templatesSource,
    templatesDirectory,
    vendorPresent,
    requiredInclude
  }
}

async function buildInstaller(options) {
  assert.equal(process.platform, 'win32', 'This NSIS wrapper is Windows-only')
  const resources = await prepareShortResources()
  console.log(
    JSON.stringify({
      phase: 'short-nsis-resources',
      temporaryDirectory: resources.temporaryDirectory,
      templatesSource: resources.templatesSource,
      templatesDirectory: resources.templatesDirectory,
      includeLength: resources.requiredInclude.length,
      vendorPresent: resources.vendorPresent,
      note: 'Temporary files are retained for build diagnostics; dependencies are unchanged'
    })
  )
  const builder = require(resources.builderEntry)
  // Verify the target uses the same redirected module, not a second dependency.
  const nsisUtil = resources.requireBuilder('app-builder-lib/out/targets/nsis/nsisUtil')
  assert.equal(nsisUtil.nsisTemplatesDir, path.join(resources.templatesDirectory, 'nsis'))
  const artifacts = await builder.build({
    projectDir: PROJECT_DIR,
    targets: builder.Platform.WINDOWS.createTarget('nsis', builder.Arch.x64),
    publish: 'never',
    ...options
  })
  console.log(
    JSON.stringify({ phase: 'installer-built', artifacts, published: false, installed: false })
  )
}

async function runWithFullLogs(args) {
  // Validate before spawning; no dependency resolution or build on bad options.
  parseOptions(args)
  const logDirectory = path.join(PROJECT_DIR, 'out')
  await fsp.mkdir(logDirectory, { recursive: true })
  const stamp = `${new Date().toISOString().replace(/[:.]/g, '-')}-${process.pid}`
  const stdoutPath = path.join(logDirectory, `windows-installer-${stamp}.stdout.log`)
  const stderrPath = path.join(logDirectory, `windows-installer-${stamp}.stderr.log`)
  const stdout = fs.createWriteStream(stdoutPath, { flags: 'wx' })
  const stderr = fs.createWriteStream(stderrPath, { flags: 'wx' })
  console.log(JSON.stringify({ phase: 'build-logs', stdoutPath, stderrPath }))
  const child = spawn(process.execPath, [__filename, '--worker', ...args], {
    cwd: PROJECT_DIR,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true
  })
  child.stdout.on('data', (chunk) => {
    stdout.write(chunk)
    process.stdout.write(chunk)
  })
  child.stderr.on('data', (chunk) => {
    stderr.write(chunk)
    process.stderr.write(chunk)
  })
  const exitCode = await new Promise((resolve, reject) => {
    child.once('error', reject)
    child.once('close', (code) => resolve(code === null ? 1 : code))
  }).finally(async () => {
    await Promise.all(
      [stdout, stderr].map((stream) => new Promise((resolve) => stream.end(resolve)))
    )
  })
  process.exitCode = exitCode
  console.log(JSON.stringify({ phase: 'build-finished', exitCode, stdoutPath, stderrPath }))
}

module.exports = { parseOptions, prepareShortResources }
if (require.main === module) {
  const args = process.argv.slice(2)
  const work =
    args[0] === '--worker' ? buildInstaller(parseOptions(args.slice(1))) : runWithFullLogs(args)
  work.catch((error) => {
    // Keep the complete underlying NSIS output in stderr, not a truncated summary.
    console.error(util.inspect(error, { depth: null, maxArrayLength: null, maxStringLength: null }))
    process.exitCode = 1
  })
}
