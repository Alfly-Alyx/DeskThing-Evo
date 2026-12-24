import { execFile } from 'node:child_process'
import { dirname, isAbsolute, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { cleanMediaText } from './artworkFallback.mjs'

const executeFile = promisify(execFile)
const scriptPath = join(dirname(fileURLToPath(import.meta.url)), 'jriverArtwork.ps1')

const comparable = (value) => cleanMediaText(value).toUpperCase()

/** Read the exact active JRiver file's artwork; never start a player or search its library. */
export async function findJriverArtwork(input, options = {}) {
  if ((options.platform ?? process.platform) !== 'win32') return null
  if (input?.id != null && typeof input.id !== 'string') return null
  const id = cleanMediaText(input?.id)
  const match = /^jriver:([1-9]\d{0,9})$/.exec(id)
  const outputDirectory = options.outputDirectory
  if ((id && (!match || Number(match[1]) > 2147483647)) || !isAbsolute(outputDirectory ?? '')) return null
  const request = {
    id,
    track_name: cleanMediaText(input?.track_name),
    artist: cleanMediaText(input?.artist),
    album: cleanMediaText(input?.album)
  }
  if (!request.track_name) return null
  // The standard client replaces song.id with a timestamp. Its JRiver device
  // identity plus all three exact metadata fields can still identify the active file.
  if (!id) {
    if (input?.device_id !== 'fallback:jriver:local' || !request.artist || !request.album) return null
    request.device_id = input.device_id
  }

  try {
    const result = await (options.executeFile ?? executeFile)('powershell.exe', [
      '-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
      '-File', scriptPath,
      '-RequestBase64', Buffer.from(JSON.stringify(request), 'utf8').toString('base64'),
      '-OutputDirectory', outputDirectory
    ], { windowsHide: true, timeout: 6000, maxBuffer: 64 * 1024, encoding: 'utf8' })
    const response = JSON.parse(result.stdout.trim())
    const actualMatch = /^jriver:([1-9]\d{0,9})$/.exec(response?.id ?? '')
    if (!actualMatch || Number(actualMatch[1]) > 2147483647 || (id && response.id !== id) ||
      ['track_name', 'artist', 'album'].some((field) =>
        request[field] && comparable(request[field]) !== comparable(response[field]))) return null
    if (typeof response.path !== 'string' || !isAbsolute(response.path)) return null
    const filename = relative(outputDirectory, response.path)
    if (!new RegExp(`^jriver-${actualMatch[1]}-[a-f0-9]{24}\\.jpg$`).test(filename)) return null
    return response.path
  } catch {
    // JRiver may be closed, changing tracks, or unavailable in this desktop session.
    return null
  }
}
