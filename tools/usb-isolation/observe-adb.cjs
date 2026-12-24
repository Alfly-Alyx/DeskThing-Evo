// Read-only ADB observations over the server socket. Never starts/kills a server.
'use strict'
const net = require('node:net')
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')

class AdbSocket {
  constructor(port) {
    this.buffer = Buffer.alloc(0)
    this.ended = false
    this.socket = net.connect({ host: '127.0.0.1', port })
    this.socket.setTimeout(10000, () => this.socket.destroy(new Error('ADB socket timeout')))
    this.socket.on('data', data => { this.buffer = Buffer.concat([this.buffer, data]); this.wake?.() })
    this.socket.on('error', error => { this.error = error; this.wake?.() })
    this.socket.on('close', () => { this.ended = true; this.wake?.() })
  }
  async read(count) {
    while (this.buffer.length < count) {
      if (this.error) throw this.error
      if (this.ended) throw new Error('Unexpected ADB stream closure')
      await new Promise(resolve => { this.wake = resolve })
    }
    const result = this.buffer.subarray(0, count)
    this.buffer = this.buffer.subarray(count)
    return result
  }
  async request(service) {
    const payload = Buffer.from(service)
    this.socket.write(Buffer.concat([Buffer.from(payload.length.toString(16).padStart(4, '0')), payload]))
    const status = (await this.read(4)).toString()
    if (status === 'FAIL') throw new Error((await this.read(parseInt((await this.read(4)).toString(), 16))).toString())
    assert.equal(status, 'OKAY')
  }
  async drain(onChunk) {
    for (;;) {
      if (this.buffer.length) { const data = this.buffer; this.buffer = Buffer.alloc(0); onChunk(data.toString()) }
      if (this.error) throw this.error
      if (this.ended) return
      await new Promise(resolve => { this.wake = resolve })
    }
  }
  close() { this.socket.destroy() }
}

async function devices(port) {
  const adb = new AdbSocket(port)
  try {
    await adb.request('host:devices-l')
    const length = parseInt((await adb.read(4)).toString(), 16)
    assert.ok(Number.isInteger(length) && length >= 0 && length <= 65535)
    return (await adb.read(length)).toString().trim().split(/\r?\n/).filter(Boolean).map(line => {
      const [serial, state, ...tokens] = line.trim().split(/\s+/)
      const transportId = tokens.find(token => token.startsWith('transport_id:'))?.split(':')[1]
      return { serial, state, tokens, transportId, deskThing: tokens.includes('product:spotify-car-thing') && tokens.includes('model:Car_Thing') }
    })
  } finally { adb.close() }
}

async function shell(port, device, command, onChunk, onReady) {
  assert.match(device.transportId || '', /^\d+$/)
  const adb = new AdbSocket(port)
  try {
    await adb.request(`host:transport-id:${device.transportId}`)
    await adb.request(`shell:${command}`)
    onReady?.(adb)
    await adb.drain(onChunk)
  } finally { adb.close() }
}

async function main() {
  const [mode, portArg, destination, durationArg] = process.argv.slice(2)
  const port = Number(portArg)
  assert.ok([5037, 5038].includes(port))
  assert.ok(['snapshot', 'monitor'].includes(mode))
  const report = { mode, port, started: new Date().toISOString(), devices: await devices(port) }
  const save = () => { if (destination) fs.writeFileSync(path.resolve(destination), JSON.stringify(report, null, 2) + '\n') }
  if (mode === 'snapshot') {
    for (const device of report.devices.filter(d => d.state === 'device')) {
      device.observation = ''
      try { await shell(port, device, 'cat /proc/sys/kernel/random/boot_id; cat /proc/uptime', text => { device.observation += text }) }
      catch (error) { device.error = error.message }
    }
  } else {
    assert.equal(port, 5037, 'Only observe phone streams on the shared server')
    const duration = Number(durationArg || 180)
    assert.ok(duration >= 10 && duration <= 600)
    const phones = report.devices.filter(d => d.state === 'device' && !d.deskThing)
    assert.ok(phones.length, 'No phones to monitor')
    const sockets = []
    const monitors = phones.map(async device => {
      device.samples = 0
      device.maxGapMs = 0
      let pending = ''
      let last
      try {
        await shell(port, device, 'while true; do cat /proc/uptime; sleep 1; done', chunk => {
          pending += chunk
          const lines = pending.split('\n')
          pending = lines.pop()
          for (const line of lines.filter(l => /^\d+\.\d+ /.test(l.trim()))) {
            const now = Date.now()
            if (last) device.maxGapMs = Math.max(device.maxGapMs, now - last)
            last = now
            device.samples++
            device.lastSample = line.trim()
            device.lastSeen = new Date(now).toISOString()
          }
        }, adb => { adb.socket.setTimeout(0); sockets.push(adb) })
        if (!report.stopping) device.unexpectedClosure = true
      } catch (error) { if (!report.stopping) device.error = error.message }
      save()
    })
    const timer = setInterval(save, 1000)
    console.log(JSON.stringify({ monitoring: phones.map(d => d.serial), durationSeconds: duration, report: destination }))
    await new Promise(resolve => setTimeout(resolve, duration * 1000))
    report.stopping = true
    for (const adb of sockets) adb.close()
    await Promise.all(monitors)
    clearInterval(timer)
    // Wi-Fi buffering and device power saving affect cadence, not connection identity.
    report.continuous = phones.every(d => d.samples >= 3 && !d.error && !d.unexpectedClosure)
  }
  report.finished = new Date().toISOString()
  save()
  console.log(JSON.stringify(report, null, 2))
}
module.exports = { AdbSocket, devices, shell }
if (require.main === module) main().catch(error => { console.error(error); process.exitCode = 1 })
