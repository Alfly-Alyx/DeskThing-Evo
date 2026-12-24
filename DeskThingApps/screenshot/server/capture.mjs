import http from 'node:http'
import { mkdir, open } from 'node:fs/promises'
import { isAbsolute, join, normalize } from 'node:path'
import { randomUUID } from 'node:crypto'
import WebSocket from 'ws'
import { discoverDevice, openDebugStream } from './adb.mjs'

const MAX_JSON = 1024 * 1024
const MAX_CDP = 16 * 1024 * 1024
export const CLIENT_PATH = '/usr/share/qt-superbird-app/webapp/index.html'
export const CAPTURE_PARAMS = Object.freeze({ format: 'png', fromSurface: false })

export function selectPage(targets) {
  if (!Array.isArray(targets)) throw new Error('La liste des pages du DeskThing est invalide.')
  const matches = targets.filter(target => {
    try {
      const url = new URL(target.url)
      return target.type === 'page' && url.protocol === 'file:' && !url.host &&
        decodeURIComponent(url.pathname) === CLIENT_PATH && !url.search
    } catch { return false }
  })
  if (matches.length !== 1) throw new Error('La page principale DeskThing est absente ou ambiguë ; capture refusée.')
  const page = matches[0]
  const ws = new URL(page.webSocketDebuggerUrl)
  // The advertised port is the device port. Never connect to an advertised host directly.
  if (ws.protocol !== 'ws:' || !['127.0.0.1', 'localhost', '[::1]'].includes(ws.hostname) ||
      ws.username || ws.password || ws.search || ws.hash || !/^\/devtools\/page\/[A-Za-z0-9_-]+$/.test(ws.pathname)) {
    throw new Error('L’adresse de débogage de la page DeskThing est invalide.')
  }
  return ws.pathname
}

export async function readTargets(device, options = {}) {
  const stream = await (options.openStream ?? openDebugStream)(device, options)
  const agent = new http.Agent({ keepAlive: false })
  agent.createConnection = () => stream
  try {
    return await new Promise((resolve, reject) => {
      const request = http.get({ host: '127.0.0.1', port: 2222, path: '/json/list', agent, signal: options.signal }, response => {
        if (response.statusCode !== 200) {
          response.resume()
          reject(new Error('Le débogage Chromium du DeskThing est indisponible.'))
          return
        }
        let size = 0
        const chunks = []
        response.on('data', chunk => {
          size += chunk.length
          if (size > MAX_JSON) return request.destroy(new Error('La liste des pages est trop volumineuse.'))
          chunks.push(chunk)
        })
        response.on('error', reject)
        response.on('end', () => {
          try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))) }
          catch { reject(new Error('La réponse du débogueur Chromium est invalide.')) }
        })
      })
      request.setTimeout(options.timeoutMs ?? 12000, () => request.destroy(new Error('Le débogueur Chromium ne répond pas.')))
      request.on('error', reject)
      stream.resume()
    })
  } finally {
    agent.destroy()
    stream.destroy()
  }
}

export function validatePng(base64) {
  if (typeof base64 !== 'string' || !base64.length || base64.length > MAX_CDP ||
      base64.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(base64)) throw new Error('Le PNG reçu est invalide.')
  const png = Buffer.from(base64, 'base64')
  if (png.length < 45 || !png.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) ||
      png.readUInt32BE(8) !== 13 || png.toString('ascii', 12, 16) !== 'IHDR') throw new Error('Le fichier reçu n’est pas un PNG.')
  const width = png.readUInt32BE(16)
  const height = png.readUInt32BE(20)
  if (!width || !height || width > 8192 || height > 8192 || width * height > 16777216) throw new Error('Les dimensions du PNG sont invalides.')
  let offset = 8
  let hasImage = false
  let ended = false
  while (offset + 12 <= png.length) {
    const length = png.readUInt32BE(offset)
    if (length > png.length - offset - 12) throw new Error('Le PNG reçu est tronqué.')
    const type = png.toString('ascii', offset + 4, offset + 8)
    if (type === 'IDAT') hasImage = true
    offset += 12 + length
    if (type === 'IEND') { ended = length === 0 && offset === png.length; break }
  }
  if (!hasImage || !ended) throw new Error('Le PNG reçu est incomplet.')
  return { png, width, height }
}

export async function capturePage(device, path, options = {}) {
  if (!/^\/devtools\/page\/[A-Za-z0-9_-]+$/.test(path)) throw new Error('Invalid CDP path')
  const stream = await (options.openStream ?? openDebugStream)(device, options)
  let ws
  try {
    return await new Promise((resolve, reject) => {
      let settled = false
      const finish = (error, result) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        options.signal?.removeEventListener('abort', abort)
        if (error) reject(error)
        else resolve(result)
      }
      const abort = () => finish(new Error('Capture interrompue.'))
      const timer = setTimeout(() => finish(new Error('La capture du DeskThing a expiré.')), options.timeoutMs ?? 12000)
      ws = new WebSocket(`ws://127.0.0.1:2222${path}`, {
        createConnection: () => stream,
        perMessageDeflate: false,
        handshakeTimeout: options.timeoutMs ?? 12000,
        maxPayload: MAX_CDP
      })
      options.signal?.addEventListener('abort', abort, { once: true })
      if (options.signal?.aborted) abort()
      ws.once('open', () => {
        // fromSurface:false captures the compositor's visible 800×480 view on
        // Chrome 69, including the DeskThing controls layered over app OOPIFs.
        // No emulation, scrolling, navigation or resizing is performed.
        ws.send(JSON.stringify({
          id: 1,
          method: 'Page.captureScreenshot',
          params: CAPTURE_PARAMS
        }))
      })
      ws.on('message', (raw, binary) => {
        if (binary) return finish(new Error('Réponse Chromium inattendue.'))
        let message
        try { message = JSON.parse(raw.toString('utf8')) }
        catch { return finish(new Error('Réponse Chromium illisible.')) }
        if (message.id !== 1) return
        if (message.error) return finish(new Error('Ce Chromium ne permet pas la capture ; aucune modification effectuée.'))
        try { finish(null, validatePng(message.result?.data)) }
        catch (error) { finish(error) }
      })
      ws.once('error', error => finish(error))
      ws.once('close', () => finish(new Error('Le DeskThing s’est déconnecté pendant la capture.')))
      stream.resume()
    })
  } finally {
    ws?.terminate()
    stream.destroy()
  }
}

export async function saveCapture(result, directory, { signal } = {}) {
  if (typeof directory !== 'string' || !directory.trim() || !isAbsolute(directory) || directory.includes('\0')) {
    throw new Error('Choisissez un chemin de dossier absolu dans les options de Screenshot.')
  }
  if (signal?.aborted) throw new Error('Capture interrompue.')
  const folder = normalize(directory)
  await mkdir(folder, { recursive: true })
  if (signal?.aborted) throw new Error('Capture interrompue.')
  // No serial number in the name: a shared capture must not identify the device.
  const filename = `DeskThing-${new Date().toISOString().replace(/[:.]/g, '-')}-${randomUUID().slice(0, 8)}.png`
  const path = join(folder, filename)
  const handle = await open(path, 'wx', 0o600)
  try { await handle.writeFile(result.png) }
  finally { await handle.close() }
  return { path, width: result.width, height: result.height }
}

export async function takeScreenshot(clients, options) {
  const device = await discoverDevice(clients, options)
  const targets = await readTargets(device, options)
  const path = selectPage(targets)
  const result = await capturePage(device, path, options)
  return saveCapture(result, options.directory, options)
}
