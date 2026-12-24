/** @returns {'cover' | 'contain'} */
export function getImageFit(settings) {
  return settings?.imageFit?.value === 'contain' ? 'contain' : 'cover'
}

/** Accept the standard client's image URLs, never executable or local-file schemes. */
export function getArtworkUrl(song) {
  if (typeof song?.thumbnail !== 'string') return null
  const value = song.thumbnail.trim()
  if (!value || /^(?:nothing|none|null|undefined)$/i.test(value)) return null
  if (/^(?:https?:\/\/|blob:|data:image\/)/i.test(value)) return value
  if (/^(?:\/|\.\/|\.\.\/)/.test(value) && !value.includes('\\')) return value
  return null
}

/**
 * @param {unknown} song
 * @param {string | null | Set<string>} failedUrl
 * @param {string | null} [fallbackUrl]
 */
export function getVisibleArtwork(song, failedUrl, fallbackUrl = null) {
  const primary = getArtworkUrl(song)
  const failed = url => failedUrl instanceof Set ? failedUrl.has(url) : url === failedUrl
  if (primary && !failed(primary)) return primary
  return typeof fallbackUrl === 'string' && !failed(fallbackUrl) ? fallbackUrl : null
}

export function getArtworkLookupParams(song) {
  const clean = value => getDisplayableMediaText(value).replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ').trim().slice(0, 300)
  return {
    artist: clean(song?.artist),
    album: clean(song?.album),
    track_name: clean(song?.track_name),
    device_id: typeof song?.device_id === 'string' ? song.device_id : undefined,
    // The standard client generates a fresh timestamp ID on every music tick.
    // Only JRiver's explicit file key identifies the actual track.
    id: typeof song?.id === 'string' && /^jriver:\d+$/.test(song.id) ? song.id : undefined
  }
}

export const getArtworkLookupKey = (song) => {
  const input = getArtworkLookupParams(song)
  return `${input.artist}\n${input.album}`
}

export function getArtworkSourceKey(song) {
  const input = getArtworkLookupParams(song)
  return JSON.stringify([input.id, input.device_id, input.artist, input.album,
    input.track_name, getArtworkUrl(song)])
}

let artworkRequestSequence = 0

/** Bounded retries also cover a missing response or an image that fails to load. */
export function createArtworkLookup({
  key, request, onResult,
  requestId = `${Date.now().toString(36)}-${(++artworkRequestSequence).toString(36)}`,
  setTimer = (callback, delay) => setTimeout(callback, delay),
  clearTimer = timer => clearTimeout(timer),
  maxAttempts = 3, retryDelay = 2000, responseTimeout = 8000
}) {
  let active = true
  let resolved = false
  let attempts = 0
  let timer = null
  const clear = () => {
    if (timer !== null) clearTimer(timer)
    timer = null
  }
  const schedule = delay => {
    clear()
    if (active && !resolved && attempts < maxAttempts) timer = setTimer(send, delay)
  }
  const send = () => {
    clear()
    if (!active || resolved || attempts >= maxAttempts) return
    attempts++
    timer = setTimer(send, responseTimeout)
    try { request(requestId) } catch { schedule(retryDelay) }
  }
  return {
    requestId,
    start: send,
    receive(payload) {
      if (!active || resolved || payload?.key !== key || payload?.requestId !== requestId) return false
      clear()
      if (typeof payload.url === 'string' && payload.url.trim()) {
        resolved = true
        onResult(payload.url)
      } else {
        schedule(retryDelay)
      }
      return true
    },
    imageFailed() {
      if (!active) return
      resolved = false
      schedule(retryDelay)
    },
    stop() {
      active = false
      clear()
    }
  }
}

export function getArtworkStyle(settings) {
  return {
    width: '100%',
    height: '100%',
    objectFit: getImageFit(settings),
    objectPosition: '50% 50%'
  }
}

// Keep the same placeholder handling as VinylPlayer, including repeated and
// invisible variants of "Nothing"/"No media" returned by some audio sources.
const INVISIBLE_MEDIA_CHARACTERS = /[\u200B-\u200D\u2060\uFEFF]/g
const EMPTY_MEDIA_TEXT = /^(?:nothing|none|unknown|nomedia|notrack|nosong|notitle|noartist|noalbum)+$/

export function getDisplayableMediaText(value) {
  if (typeof value !== 'string') return ''
  const text = value.normalize('NFKC').replace(INVISIBLE_MEDIA_CHARACTERS, '')
    .replace(/\s+/g, ' ').trim()
  const placeholderKey = text.toLowerCase().replace(/[^a-z]/g, '')
  return EMPTY_MEDIA_TEXT.test(placeholderKey) ? '' : text
}

export function getMediaText(song) {
  return {
    album: getDisplayableMediaText(song?.album),
    title: getDisplayableMediaText(song?.track_name),
    artist: getDisplayableMediaText(song?.artist)
  }
}

/** Prefer the host's already formatted clock, as Vinyl does (including 24 h). */
export function getClockText(payload) {
  if (typeof payload === 'string') return payload.trim()
  if (!payload || !Number.isFinite(payload.utcTime) || !Number.isFinite(payload.timezoneOffset)) return ''
  const date = new Date(payload.utcTime - payload.timezoneOffset * 60000)
  if (!Number.isFinite(date.getTime())) return ''
  const hours = date.getUTCHours()
  return `${hours % 12 || 12}:${String(date.getUTCMinutes()).padStart(2, '0')} ${hours >= 12 ? 'PM' : 'AM'}`
}
