import net from 'node:net'

const MAX_INVENTORY = 65535
export const SAFE_SERIAL = /^[A-Za-z0-9._-]{1,128}$/

// This module deliberately exposes no general ADB command, shell, forward or lifecycle API.
export function encodeService(service) {
  const bytes = Buffer.from(service, 'utf8')
  if (!bytes.length || bytes.length > 65535) throw new Error('Invalid ADB request length')
  return Buffer.concat([Buffer.from(bytes.length.toString(16).padStart(4, '0')), bytes])
}

export class SocketReader {
  constructor(socket, limit = MAX_INVENTORY + 16) {
    this.socket = socket
    this.limit = limit
    this.buffer = Buffer.alloc(0)
    this.failure = null
    this.pending = null
    this.onData = data => {
      if (this.buffer.length + data.length > this.limit) return this.fail(new Error('ADB response too large'))
      this.buffer = Buffer.concat([this.buffer, data])
      this.flush()
    }
    this.onError = error => this.fail(error)
    this.onEnd = () => this.fail(new Error('ADB connection closed'))
    socket.on('data', this.onData)
    socket.on('error', this.onError)
    socket.on('end', this.onEnd)
    socket.on('close', this.onEnd)
  }
  fail(error) {
    this.failure = error
    this.flush()
  }
  flush() {
    if (!this.pending) return
    if (this.buffer.length >= this.pending.length) {
      const { length, resolve } = this.pending
      this.pending = null
      const bytes = this.buffer.subarray(0, length)
      this.buffer = this.buffer.subarray(length)
      resolve(bytes)
    } else if (this.failure) {
      const { reject } = this.pending
      this.pending = null
      reject(this.failure)
    }
  }
  read(length) {
    if (this.pending || length < 0 || length > this.limit) return Promise.reject(new Error('Invalid ADB read'))
    return new Promise((resolve, reject) => {
      this.pending = { length, resolve, reject }
      this.flush()
    })
  }
  async string() {
    const header = (await this.read(4)).toString('ascii')
    if (!/^[a-fA-F0-9]{4}$/.test(header)) throw new Error('Invalid ADB response length')
    return (await this.read(parseInt(header, 16))).toString('utf8')
  }
  async status() {
    const status = (await this.read(4)).toString('ascii')
    if (status === 'OKAY') return
    if (status === 'FAIL') throw new Error(`ADB refused: ${(await this.string()).slice(0, 400)}`)
    throw new Error('Invalid ADB response status')
  }
  detach() {
    this.socket.pause()
    this.socket.off('data', this.onData)
    this.socket.off('error', this.onError)
    this.socket.off('end', this.onEnd)
    this.socket.off('close', this.onEnd)
    if (this.buffer.length) this.socket.unshift(this.buffer)
    this.buffer = Buffer.alloc(0)
  }
}

async function connect(port, signal, timeoutMs) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid ADB port')
  const socket = net.createConnection({ host: '127.0.0.1', port, signal })
  // Retain an error handler during protocol handoff; consumers install their own handlers.
  socket.on('error', () => {})
  socket.setTimeout(timeoutMs, () => socket.destroy(new Error('ADB request timed out')))
  await new Promise((resolve, reject) => {
    socket.once('connect', resolve)
    socket.once('error', reject)
  })
  return socket
}

export async function listDevices(port, { signal, timeoutMs = 1800 } = {}) {
  const socket = await connect(port, signal, timeoutMs)
  const reader = new SocketReader(socket)
  try {
    socket.write(encodeService('host:devices-l'))
    await reader.status()
    return parseDevices(await reader.string(), port)
  } finally {
    reader.detach()
    socket.destroy()
  }
}

export function parseDevices(text, port) {
  const devices = []
  for (const line of text.split(/\r?\n/).filter(line => line.trim())) {
    const [serial, state, ...fields] = line.trim().split(/\s+/)
    if (!SAFE_SERIAL.test(serial ?? '') || !/^[a-z_]{1,32}$/i.test(state ?? '')) {
      // Wireless-phone serials commonly contain a colon. They are outside the
      // deliberately narrow DeskThing identity grammar and are ignored.
      continue
    }
    const properties = {}
    let malformed = false
    for (const field of fields) {
      const colon = field.indexOf(':')
      const key = field.slice(0, colon)
      if (colon < 1 || !/^[a-zA-Z_]+$/.test(key) || Object.hasOwn(properties, key)) {
        malformed = true
        break
      }
      properties[key] = field.slice(colon + 1)
    }
    if (!malformed) devices.push({ serial, state, port, product: properties.product, model: properties.model })
  }
  return devices
}

export function serverPorts(mode = 'auto', customPort = '') {
  if (customPort.trim()) {
    if (!/^[0-9]{1,5}$/.test(customPort.trim())) throw new Error('Le port ADB personnalisé est invalide.')
    const port = Number(customPort)
    if (port < 1 || port > 65535) throw new Error('Le port ADB personnalisé est invalide.')
    return [port]
  }
  if (mode === 'evo') return [5038]
  if (mode === 'standard') return [5037]
  if (mode !== 'auto') throw new Error('Le mode de connexion est invalide.')
  return [5038, 5037]
}

const isDeskThing = device =>
  device.state === 'device' && device.product === 'spotify-car-thing' &&
  device.model === 'Car_Thing' && SAFE_SERIAL.test(device.serial)

export function selectDevice(clients, inventory, { clientId = '', preferredSerial = '' } = {}) {
  if (!Array.isArray(clients)) throw new Error('La liste des clients DeskThing est indisponible.')
  if (preferredSerial && !SAFE_SERIAL.test(preferredSerial)) {
    throw new Error('Le numéro ADB configuré est invalide.')
  }
  const connectedDeskThings = inventory.filter(isDeskThing)
  const candidates = clients.filter(client => !clientId || client.clientId === clientId)
    .map(client => ({ clientId: client.clientId, identifier: client.identifiers?.adb }))
    .filter(client => client.identifier?.active === true && SAFE_SERIAL.test(client.identifier.id))
    .filter(client => !preferredSerial || client.identifier.id === preferredSerial)
    .flatMap(client => connectedDeskThings
      .filter(device => device.serial === client.identifier.id)
      .map(device => ({ ...device, clientId: client.clientId })))
  if (candidates.length !== 1) {
    throw new Error('Sélectionnez un seul DeskThing connecté dans les options de Screenshot.')
  }
  return candidates[0]
}

export async function discoverDevice(clients, options = {}) {
  // Servers are asked in order, and the next one only if the previous one
  // shows no DeskThing: in automatic mode the standard server (5037, shared
  // with other Android tools) is not queried while EVO's own server has one.
  const list = options.listDevices ?? listDevices
  const inventory = []
  for (const port of serverPorts(options.mode, options.customPort)) {
    try { inventory.push(...await list(port, options)) }
    catch (error) {
      if (options.signal?.aborted) throw error
      // An unavailable server is never started. Selection still requires an exact, unique identity.
    }
    if (inventory.some(isDeskThing)) break
  }
  return selectDevice(clients, inventory, options)
}

export async function openDebugStream(device, { signal, timeoutMs = 12000 } = {}) {
  if (!SAFE_SERIAL.test(device.serial)) throw new Error('Invalid device serial')
  // Revalidate on every new stream, including the WebSocket stream after /json/list.
  const inventory = await listDevices(device.port, { signal, timeoutMs: Math.min(timeoutMs, 1800) })
  const matches = inventory.filter(item => item.serial === device.serial)
  if (matches.length !== 1 || matches[0].state !== 'device' || matches[0].product !== 'spotify-car-thing' || matches[0].model !== 'Car_Thing') {
    throw new Error('Le DeskThing a changé ou s’est déconnecté pendant la capture.')
  }
  const socket = await connect(device.port, signal, timeoutMs)
  const reader = new SocketReader(socket)
  try {
    socket.write(encodeService(`host:transport:${device.serial}`))
    await reader.status()
    socket.write(encodeService('tcp:2222'))
    await reader.status()
    reader.detach()
    return socket
  } catch (error) {
    reader.detach()
    socket.destroy()
    throw error
  }
}
