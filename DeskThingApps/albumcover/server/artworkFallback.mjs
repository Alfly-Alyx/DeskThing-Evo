import { readdir } from 'node:fs/promises'
import { isAbsolute, join, parse } from 'node:path'
import { homedir } from 'node:os'

const IMAGE_EXTENSION = /\.(?:jpe?g|png|webp)$/i
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/g

export function cleanMediaText(value) {
  return typeof value === 'string'
    ? value.normalize('NFKC').replace(CONTROL_CHARACTERS, ' ').replace(/\s+/g, ' ').trim().slice(0, 300)
    : ''
}

export function artworkKey(input) {
  return `${cleanMediaText(input?.artist)}\n${cleanMediaText(input?.album)}`
}

export function comparableArtworkName(value) {
  return cleanMediaText(value).normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
}

export function selectArtworkFilename(filenames, input) {
  const artist = cleanMediaText(input?.artist)
  const album = cleanMediaText(input?.album)
  if (!album) return null
  const exact = new Set([
    artist && comparableArtworkName(`${artist} - ${album}`),
    comparableArtworkName(album)
  ].filter(Boolean))
  const matches = filenames.filter((name) => IMAGE_EXTENSION.test(name) &&
    exact.has(comparableArtworkName(parse(name).name)))
  return matches.length === 1 ? matches[0] : null
}

async function automaticJriverDirectories(appData, read = readdir) {
  if (!appData) return []
  const root = join(appData, 'J River')
  try {
    const entries = await read(root, { withFileTypes: true })
    return entries.filter((entry) => entry.isDirectory() && /^Media Center \d+$/i.test(entry.name))
      .sort((left, right) => Number(right.name.match(/\d+/)?.[0]) - Number(left.name.match(/\d+/)?.[0]))
      .map((entry) => join(root, entry.name, 'Cover Art', 'Albums'))
  } catch { return [] }
}

export function defaultArtworkAppData(platform = process.platform, environment = process.env) {
  if (environment.APPDATA) return environment.APPDATA
  return platform === 'win32' ? join(homedir(), 'AppData', 'Roaming') : ''
}

export async function findLocalArtwork(input, options = {}) {
  const configured = cleanMediaText(options.configuredDirectory)
  const directories = configured && isAbsolute(configured)
    ? [configured]
    : await automaticJriverDirectories(options.appData ?? defaultArtworkAppData(), options.readDirectory)
  const read = options.readDirectory ?? readdir
  for (const directory of directories) {
    try {
      const entries = await read(directory, { withFileTypes: true })
      const filename = selectArtworkFilename(
        entries.filter((entry) => entry.isFile()).map((entry) => entry.name), input
      )
      if (filename) return join(directory, filename)
    } catch { /* Missing or inaccessible fallback directories are expected. */ }
  }
  return null
}
