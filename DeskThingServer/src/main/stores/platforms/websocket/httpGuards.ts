import { lookup } from 'node:dns/promises'
import { lookup as lookupCallback, type LookupAddress } from 'node:dns'
import { realpathSync } from 'node:fs'
import { request as httpRequest, type IncomingMessage } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { isIP } from 'node:net'
import { networkInterfaces } from 'node:os'
import { resolve, sep } from 'node:path'
import { Readable } from 'node:stream'

/**
 * Protections of the local server that the DeskThing and its apps talk to.
 *
 * The Car Thing reaches it through ADB, so through this PC: by default the
 * server answers this PC only. Devices on the same network (a phone or a
 * tablet opened on the PC's address) are served only when the user allows it.
 */

const LOOPBACK_NAMES = new Set(['localhost', '127.0.0.1', '::1', '[::1]'])

export function isLoopbackAddress(address: string | undefined): boolean {
  if (!address) return false
  const plain = address.replace(/^::ffff:/i, '')
  return plain === '::1' || /^127\./.test(plain)
}

/** Addresses of this PC, IPv4 and IPv6, without the zone suffix. */
export function getOwnAddresses(): Set<string> {
  const own = new Set<string>()
  for (const entries of Object.values(networkInterfaces())) {
    for (const entry of entries ?? []) own.add(entry.address.split('%')[0].toLowerCase())
  }
  return own
}

function hostnameOf(hostHeader: string): string {
  const host = hostHeader.trim().toLowerCase()
  if (host.startsWith('[')) return host.slice(0, host.indexOf(']') + 1)
  const colon = host.lastIndexOf(':')
  return colon > 0 && host.indexOf(':') === colon ? host.slice(0, colon) : host
}

/**
 * The Host header names this PC. A web page that renames its own site to
 * 127.0.0.1 (DNS rebinding) still sends its site's name here, and is refused.
 */
export function isAllowedHost(
  hostHeader: string | undefined,
  allowNetwork: boolean,
  ownAddresses: Set<string> = getOwnAddresses()
): boolean {
  if (!hostHeader) return false
  const hostname = hostnameOf(hostHeader)
  if (LOOPBACK_NAMES.has(hostname)) return true
  if (!allowNetwork) return false
  return ownAddresses.has(hostname.replace(/^\[|\]$/g, ''))
}

/** Same check for the peer: another device is served only when allowed. */
export function isAllowedPeer(remoteAddress: string | undefined, allowNetwork: boolean): boolean {
  return allowNetwork || isLoopbackAddress(remoteAddress)
}

/**
 * The Car Thing's own browser (Chrome on Linux aarch64). A web page cannot
 * change the user agent its browser sends, so a file opened from this PC's
 * disk in a Windows browser does not pass for the Car Thing.
 */
export function isCarThingAgent(userAgent: string | undefined): boolean {
  return !!userAgent && /\bLinux aarch64\b/.test(userAgent)
}

/**
 * A browser always names the page behind a request. Accepted: no page (apps,
 * the desktop window, command-line tools), the Car Thing's own file:// page,
 * and pages served by this server itself. Any other web site is refused, so a
 * page open in a browser cannot drive the DeskThing or read its answers.
 */
export function isAllowedOrigin(
  origin: string | undefined,
  hostHeader: string | undefined,
  userAgent?: string
): boolean {
  if (origin == null || origin === '') return true
  if (origin === 'file://') return isCarThingAgent(userAgent)
  if (!hostHeader) return false
  const host = hostHeader.trim().toLowerCase()
  return origin.toLowerCase() === `http://${host}` || origin.toLowerCase() === `https://${host}`
}

/**
 * Joins a request's parts under a folder, or returns undefined when the result
 * would be outside that folder.
 */
export function safeJoin(base: string, ...parts: string[]): string | undefined {
  const root = resolve(base)
  for (const part of parts) {
    if (part.includes('\0')) return undefined
  }
  const target = resolve(root, ...parts)
  if (!isInside(root, target)) return undefined
  // A link or junction placed in the folder must not lead outside it.
  try {
    const realRoot = realpathSync.native(root)
    const realTarget = realpathSync.native(target)
    if (!isInside(realRoot, realTarget)) return undefined
  } catch {
    // The file does not exist (yet): the route answers 404 by itself.
  }
  return target
}

function isInside(root: string, target: string): boolean {
  const a = root.toLowerCase()
  const b = target.toLowerCase()
  return b === a || b.startsWith(a.endsWith(sep) ? a : a + sep)
}

export const IMAGE_FILE = /\.(?:svg|png|jpe?g|gif|webp|ico|bmp)$/i

/** ::ffff:7f00:1, as URL writes ::ffff:127.0.0.1, back to 127.0.0.1. */
function unmapIPv4(address: string): string {
  const lower = address.toLowerCase()
  const hex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(lower)
  if (hex) {
    const high = parseInt(hex[1], 16)
    const low = parseInt(hex[2], 16)
    return `${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`
  }
  return lower.replace(/^::ffff:/, '')
}

function isBlockedAddress(address: string): boolean {
  const plain = unmapIPv4(address)
  if (isIP(plain) === 4) {
    const [a, b, c] = plain.split('.').map(Number)
    return (
      a === 0 || // this network
      a === 127 || // loopback
      (a === 169 && b === 254) || // link-local, cloud metadata
      (a === 192 && b === 0 && c === 0) || // IETF protocol assignments
      (a === 198 && (b === 18 || b === 19)) || // benchmarking
      a >= 224 // multicast, reserved, broadcast
    )
  }
  return (
    plain === '::' ||
    plain === '::1' ||
    plain.startsWith('fe8') ||
    plain.startsWith('fe9') ||
    plain.startsWith('fea') ||
    plain.startsWith('feb') ||
    plain.startsWith('ff')
  )
}

/**
 * The relay fetches covers and icons on the Internet or the home network for
 * the DeskThing. It never reaches this PC itself: services there (a player's
 * remote control page, for one) trust anything that comes from this PC.
 */
export async function checkProxyTarget(raw: string): Promise<URL | undefined> {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return undefined
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined
  if (url.username || url.password) return undefined
  const hostname = url.hostname.replace(/^\[|\]$/g, '')
  if (LOOPBACK_NAMES.has(hostname.toLowerCase())) return undefined
  const own = getOwnAddresses()
  let addresses: string[]
  try {
    addresses = isIP(hostname)
      ? [hostname]
      : (await lookup(hostname, { all: true, verbatim: true })).map((entry) => entry.address)
  } catch {
    return undefined
  }
  if (!addresses.length) return undefined
  if (addresses.some((address) => isBlockedAddress(address) || own.has(unmapIPv4(address))))
    return undefined
  return url
}

function isRefusedTarget(address: string): boolean {
  return isBlockedAddress(address) || getOwnAddresses().has(unmapIPv4(address))
}

type LookupCallback = (
  error: NodeJS.ErrnoException | null,
  address: string | LookupAddress[],
  family?: number
) => void

/**
 * DNS lookup for the relay's own connection: the address checked is the one
 * connected to, so a name that switches to 127.0.0.1 after the first check
 * (DNS rebinding) is refused at connect time.
 */
export function guardedLookup(
  hostname: string,
  options: { all?: boolean; family?: number } | number,
  callback: LookupCallback
): void {
  const opts = typeof options === 'number' ? { family: options } : (options ?? {})
  lookupCallback(hostname, { ...opts, all: true, verbatim: true }, (error, addresses) => {
    if (error) return callback(error, [])
    const list = addresses as LookupAddress[]
    if (!list.length || list.some((entry) => isRefusedTarget(entry.address))) {
      const refused: NodeJS.ErrnoException = new Error(`Address not allowed: ${hostname}`)
      refused.code = 'EADDRNOTALLOWED'
      return callback(refused, [])
    }
    if (opts.all) return callback(null, list)
    return callback(null, list[0].address, list[0].family)
  })
}

const PROXY_TIMEOUT_MS = 15_000
const NULL_BODY = new Set([101, 204, 205, 304])

function requestOnce(url: URL): Promise<IncomingMessage> {
  return new Promise((resolveResponse, reject) => {
    const send = url.protocol === 'https:' ? httpsRequest : httpRequest
    const request = send(url, {
      method: 'GET',
      lookup: guardedLookup as never,
      timeout: PROXY_TIMEOUT_MS,
      headers: { 'user-agent': 'DeskThing', accept: '*/*' }
    })
    request.on('response', resolveResponse)
    request.on('timeout', () => request.destroy(new Error('Relay timed out')))
    request.on('error', reject)
    request.end()
  })
}

/**
 * Fetches for the relay: each hop (redirects included) is checked by name,
 * then again by the address actually connected to.
 */
export async function fetchProxyTarget(raw: string, maxRedirects = 3): Promise<Response | undefined> {
  let current = raw
  for (let hop = 0; hop <= maxRedirects; hop++) {
    const url = await checkProxyTarget(current)
    if (!url) return undefined
    let upstream: IncomingMessage
    try {
      upstream = await requestOnce(url)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EADDRNOTALLOWED') return undefined
      throw error
    }
    const status = upstream.statusCode ?? 502
    const location = upstream.headers.location
    if (status >= 300 && status < 400 && location) {
      upstream.resume()
      current = new URL(location, url).toString()
      continue
    }
    const headers = new Headers()
    for (const [key, value] of Object.entries(upstream.headers)) {
      if (value == null) continue
      headers.set(key, Array.isArray(value) ? value.join(', ') : value)
    }
    if (NULL_BODY.has(status)) {
      upstream.resume()
      return new Response(null, { status, headers })
    }
    return new Response(Readable.toWeb(upstream) as ReadableStream, { status, headers })
  }
  return undefined
}

/** Headers of the upstream answer that the relay passes on. */
export const RELAYED_HEADERS = [
  'content-type',
  'content-length',
  'cache-control',
  'etag',
  'last-modified',
  'expires'
]
