import { createHash } from 'node:crypto'
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, extname, join, resolve as resolvePath } from 'node:path'
import { artworkKey, cleanMediaText } from './artworkFallback.mjs'
import { touchArtwork } from './artworkCache.mjs'

const MAX_ARTWORK_BYTES = 20 * 1024 * 1024

const sameDirectory = (left, right) => {
  const a = resolvePath(left)
  const b = resolvePath(right)
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b
}

/** Keep concurrent clients/retries from repeatedly extracting the same cover. */
export function createArtworkResolver({ imageDirectory, findJriver, findLocal, now = Date.now }) {
  const pending = new Map()
  const cache = new Map()
  let lastServedPath = null
  const served = async (path, url) => {
    lastServedPath = path
    await touchArtwork(path, now())
    return url
  }

  async function resolve(input, settings) {
    if (settings.localArtworkFallback?.value === false || artworkKey(input) === '\n') return null
    const configuredDirectory = String(settings.artworkDirectory?.value ?? '')
    const key = JSON.stringify([
      artworkKey(input), cleanMediaText(input?.id), cleanMediaText(input?.device_id),
      cleanMediaText(input?.track_name), configuredDirectory
    ])
    const cached = cache.get(key)
    if (cached && cached.expires > now()) {
      if (!cached.path) return null
      try {
        await stat(cached.path)
        return await served(cached.path, cached.url)
      } catch { cache.delete(key) }
    }
    if (pending.has(key)) return pending.get(key)

    const task = (async () => {
      await mkdir(imageDirectory, { recursive: true })
      // A user-selected folder takes priority. Otherwise use JRiver's exact
      // playing-file artwork, including embedded images, before its named cache.
      let source = configuredDirectory.trim()
        ? await findLocal(input, { configuredDirectory })
        : await findJriver(input, { outputDirectory: imageDirectory })
      if (!source && !configuredDirectory.trim()) {
        source = await findLocal(input, { configuredDirectory })
      }
      let url = null
      let imagePath = null
      if (source) {
        const extension = extname(source).toLowerCase()
        if (!/^\.(jpe?g|png|webp)$/.test(extension)) throw new Error('Unsupported artwork format')
        const info = await stat(source)
        if (!info.isFile() || info.size <= 0 || info.size > MAX_ARTWORK_BYTES) {
          throw new Error('Invalid artwork size')
        }
        if (sameDirectory(dirname(source), imageDirectory)) {
          // JRiver's cover was extracted straight into the served folder, under
          // a name that already carries its content hash: serve it as it is.
          // Copying it as well left every JRiver cover on disk twice.
          imagePath = source
          url = `/resource/image/albumcover/${basename(source)}`
        } else {
          const bytes = await readFile(source)
          if (bytes.length > MAX_ARTWORK_BYTES) throw new Error('Artwork changed during read')
          // Content-based URLs also invalidate the client cache if artwork changes.
          const filename = `${createHash('sha256').update(bytes).digest('hex').slice(0, 24)}${extension}`
          imagePath = join(imageDirectory, filename)
          await writeFile(imagePath, bytes)
          url = `/resource/image/albumcover/${filename}`
        }
      }
      cache.delete(key)
      cache.set(key, { url, path: imagePath, expires: now() + (url ? 300_000 : 1500) })
      while (cache.size > 64) cache.delete(cache.keys().next().value)
      return url
    })()
    pending.set(key, task)
    let url
    try { url = await task } finally { pending.delete(key) }
    const entry = cache.get(key)
    return url && entry?.path ? served(entry.path, url) : url
  }

  /** The cover most recently sent to a client, protected from cache cleanup. */
  resolve.lastServedPath = () => lastServedPath
  return resolve
}
