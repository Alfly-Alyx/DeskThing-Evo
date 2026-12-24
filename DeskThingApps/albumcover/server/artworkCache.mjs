import { lstat, readdir, unlink, utimes } from 'node:fs/promises'
import { join } from 'node:path'

/** Only the copies this app writes: `<hash>.ext` and JRiver's `jriver-<id>-<hash>.ext`. */
export const CACHE_FILE = /^(?:jriver-\d{1,10}-)?[0-9a-f]{24}\.(?:jpe?g|png|webp)$/

/** A cover served again counts as fresh, so a track played again keeps it. */
export async function touchArtwork(path, now = Date.now()) {
  const time = new Date(now)
  try { await utimes(path, time, time) } catch { /* gone: the next lookup recreates it */ }
}

/**
 * Deletes cache copies that have not been served for `maxAgeMs`. Original
 * images live elsewhere and are never touched; `keep` protects the cover on
 * screen. Anything that is not a plain file with a cache name is left alone.
 *
 * @param {{ imageDirectory: string, maxAgeMs: number, now?: number, keep?: Array<string | null> }} options
 */
export async function pruneArtworkCache({ imageDirectory, maxAgeMs, now = Date.now(), keep = [] }) {
  let entries
  try { entries = await readdir(imageDirectory, { withFileTypes: true }) }
  catch (error) { if (error?.code === 'ENOENT') return 0; throw error }
  const kept = new Set(keep.filter(Boolean).map((path) => path.toLowerCase()))
  let removed = 0
  for (const entry of entries) {
    if (!entry.isFile() || !CACHE_FILE.test(entry.name)) continue
    const path = join(imageDirectory, entry.name)
    if (kept.has(path.toLowerCase())) continue
    try {
      const info = await lstat(path)
      if (!info.isFile() || now - info.mtimeMs <= maxAgeMs) continue
      await unlink(path)
      removed++
    } catch { /* in use or already gone: try again next pass */ }
  }
  return removed
}
