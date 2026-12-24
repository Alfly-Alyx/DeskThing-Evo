// Hardware-test harness for the actual production handler. Building is inert.
// Running uses REAL subprocesses, ownership checks, ADB bundle derivation and
// USB discovery. Only Electron UI, settings, progress and logging are replaced.
'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const { createRequire } = require('node:module')

const SERVER_DIR = path.resolve(__dirname, '../../DeskThingServer')
const OUTPUT_FILE = path.join(__dirname, 'out/production-handler-harness.cjs')
const requireServer = createRequire(path.join(SERVER_DIR, 'package.json'))

function parseArgs(args) {
  const options = { command: 'devices -l', buildOnly: false, emptyBlacklist: false, allowPrivateRestart: false }
  const seen = new Set()
  for (let i = 0; i < args.length; i++) {
    const flag = args[i]
    if (seen.has(flag)) throw new Error(`Duplicate option: ${flag}`)
    seen.add(flag)
    if (flag === '--build-only') options.buildOnly = true
    else if (flag === '--empty-blacklist') options.emptyBlacklist = true
    else if (flag === '--allow-private-restart') options.allowPrivateRestart = true
    else if (['--resources-dir', '--user-data-dir', '--command'].includes(flag)) {
      const value = args[++i]
      if (!value || /[\0\r\n]/.test(value)) throw new Error(`Missing or invalid value: ${flag}`)
      options[{
        '--resources-dir': 'resourcesDirectory',
        '--user-data-dir': 'userDataDirectory',
        '--command': 'command'
      }[flag]] = value
    } else throw new Error(`Unknown option: ${flag}`)
  }
  if (options.buildOnly) {
    assert.equal(args.length, 1, '--build-only cannot be combined with execution options')
    return options
  }
  assert.equal(process.platform, 'win32', 'This harness is Windows-only')
  assert.ok(options.emptyBlacklist,
    'Explicit --empty-blacklist is required: this harness does not load or change user settings')
  for (const key of ['resourcesDirectory', 'userDataDirectory']) {
    const directory = options[key]
    assert.ok(directory && path.isAbsolute(directory), `${key} must be an explicit absolute path`)
    assert.ok(fs.statSync(directory).isDirectory(), `${key} does not exist`)
  }
  const isKill = /^(?:(?:-s [A-Za-z0-9._-]+|-t [0-9]+) )?kill-server$/.test(options.command)
  assert.ok(options.command === 'devices -l' || isKill,
    'Allowed commands: devices -l, kill-server, or a serial/transport-selected kill-server')
  assert.ok(!isKill || options.allowPrivateRestart,
    'kill-server requires explicit --allow-private-restart; online DeskThings will reboot')
  assert.ok(isKill || !options.allowPrivateRestart,
    '--allow-private-restart is only valid together with an explicit kill-server command')
  return options
}

async function buildHarness() {
  const { build } = requireServer('esbuild')
  const substitutes = {
    electron: `
      const config = () => globalThis.__EVO_HANDLER_HARNESS_CONFIG;
      export const app = {
        isPackaged: true,
        getPath(name) {
          if (name !== 'userData') throw new Error('Unexpected app path: ' + name);
          return config().userDataDirectory;
        },
        getAppPath() { return config().resourcesDirectory; }
      };
      export const dialog = { showMessageBox() { throw new Error('UI enrollment is disabled in this harness'); } };
      export class Notification {
        static isSupported() { return false; }
        show() { throw new Error('Notifications are disabled in this harness'); }
      }
    `,
    settings: `
      export const storeProvider = {
        async getStore(name) {
          if (name !== 'settingsStore') throw new Error('Unexpected store: ' + name);
          return { async getSetting(key) {
            if (key === 'adb_blacklist') return [...globalThis.__EVO_HANDLER_HARNESS_CONFIG.blacklist];
            throw new Error('Unexpected setting: ' + key);
          }};
        }
      };
    `,
    progress: `
      const emit = (event, args) => console.error(JSON.stringify({ harness: 'progress', event, args }));
      export const progressBus = {
        start(...args) { emit('start', args); return (...update) => emit('update', update); },
        complete(...args) { emit('complete', args); },
        error(...args) { emit('error', args); }
      };
    `,
    logger: `
      const log = (level) => (...args) => console.error(JSON.stringify({ harness: 'logger', level, args }));
      export default { info: log('info'), warn: log('warn'), error: log('error'), debug: log('debug') };
    `
  }
  const result = await build({
    absWorkingDir: SERVER_DIR,
    stdin: {
      contents: `export { handleAdbCommands } from './src/main/handlers/adbHandler';
        export { getIsolatedAdbGeneration } from './src/main/services/adbIsolation';`,
      resolveDir: SERVER_DIR,
      sourcefile: 'production-handler-harness-entry.ts',
      loader: 'ts'
    },
    outfile: OUTPUT_FILE,
    tsconfig: path.join(SERVER_DIR, 'tsconfig.node.json'),
    platform: 'node',
    format: 'cjs',
    target: 'node20',
    bundle: true,
    sourcemap: false,
    metafile: true,
    plugins: [{
      name: 'ui-and-settings-only',
      setup(plugin) {
        plugin.onResolve({ filter: /^electron$/ }, () => ({ path: 'electron', namespace: 'harness' }))
        plugin.onResolve({ filter: /^(?:@server\/stores\/storeProvider|\.\.\/stores\/storeProvider)$/ },
          () => ({ path: 'settings', namespace: 'harness' }))
        plugin.onResolve({ filter: /^@server\/services\/events\/progressBus$/ },
          () => ({ path: 'progress', namespace: 'harness' }))
        plugin.onResolve({ filter: /^@server\/utils\/logger$/ },
          () => ({ path: 'logger', namespace: 'harness' }))
        plugin.onLoad({ filter: /.*/, namespace: 'harness' },
          (args) => ({ contents: substitutes[args.path], loader: 'js' }))
      }
    }]
  })
  const inputs = Object.keys(result.metafile.inputs)
  for (const file of ['adbHandler.ts', 'adbIsolation.ts', 'adbIsolationPolicy.ts', 'adbBundle.ts', 'usbEnrollment.ts']) {
    assert.ok(inputs.some((input) => input.endsWith('/' + file)), `Production module missing: ${file}`)
  }
  assert.deepEqual(inputs.filter((input) => input.startsWith('harness:')).sort(),
    ['harness:electron', 'harness:logger', 'harness:progress', 'harness:settings'])
  return {
    output: OUTPUT_FILE,
    sha256: crypto.createHash('sha256').update(fs.readFileSync(OUTPUT_FILE)).digest('hex'),
    productionInputs: inputs.filter((input) => !input.startsWith('harness:'))
  }
}

async function main() {
  const options = parseArgs(process.argv.slice(2))
  const build = await buildHarness()
  console.error(JSON.stringify({ harness: 'build', ...build }))
  if (options.buildOnly) return
  Object.defineProperty(process, 'resourcesPath', { value: options.resourcesDirectory, configurable: true })
  // Source lookup must use the explicitly chosen installed resources, not __dirname.
  process.env.NODE_ENV = 'production'
  globalThis.__EVO_HANDLER_HARNESS_CONFIG = Object.freeze({
    resourcesDirectory: options.resourcesDirectory,
    userDataDirectory: options.userDataDirectory,
    blacklist: Object.freeze([])
  })
  console.error(JSON.stringify({
    harness: 'execution', command: options.command,
    resourcesDirectory: options.resourcesDirectory,
    userDataDirectory: options.userDataDirectory,
    blacklistMode: 'explicitly-empty',
    warning: 'REAL private ADB commands; kill-server reboots verified online DeskThings'
  }))
  const { handleAdbCommands, getIsolatedAdbGeneration } = require(OUTPUT_FILE)
  const response = await handleAdbCommands(options.command)
  console.log(JSON.stringify({
    command: options.command, response, privateServerGeneration: getIsolatedAdbGeneration()
  }))
}

module.exports = { parseArgs, buildHarness }
if (require.main === module) {
  main().catch((error) => {
    console.error(error.stack || String(error))
    process.exitCode = 1
  })
}
