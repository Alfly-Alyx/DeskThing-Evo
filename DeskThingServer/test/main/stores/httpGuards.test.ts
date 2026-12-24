import { describe, expect, it } from 'vitest'
import { join } from 'node:path'
import {
  checkProxyTarget,
  guardedLookup,
  isAllowedHost,
  isAllowedOrigin,
  isAllowedPeer,
  safeJoin
} from '../../../src/main/stores/platforms/websocket/httpGuards'

describe('local server guards', () => {
  it('keeps a request inside its folder', () => {
    const base = join('C:', 'data', 'apps')
    expect(safeJoin(base, 'audio', 'images', 'cover.png')).toBe(join(base, 'audio', 'images', 'cover.png'))
    expect(safeJoin(base, 'audio', '..', '..', 'settings.json')).toBeUndefined()
    expect(safeJoin(base, join('C:', 'other', 'file.txt'))).toBeUndefined()
  })

  it('does not follow a link placed in the folder to somewhere outside it', async () => {
    const { mkdtempSync, mkdirSync, writeFileSync, symlinkSync } = await import('node:fs')
    const { tmpdir } = await import('node:os')
    const root = mkdtempSync(join(tmpdir(), 'evo-link-'))
    mkdirSync(join(root, 'apps', 'audio'), { recursive: true })
    mkdirSync(join(root, 'outside'))
    writeFileSync(join(root, 'outside', 'secret.txt'), 'secret')
    // A junction needs no special right on Windows.
    symlinkSync(join(root, 'outside'), join(root, 'apps', 'audio', 'link'), 'junction')
    expect(safeJoin(join(root, 'apps'), 'audio', 'link', 'secret.txt')).toBeUndefined()
    writeFileSync(join(root, 'apps', 'audio', 'ok.txt'), 'ok')
    expect(safeJoin(join(root, 'apps'), 'audio', 'ok.txt')).toBe(join(root, 'apps', 'audio', 'ok.txt'))
  })

  it('refuses at connect time a name that now points to this PC (DNS rebinding)', async () => {
    const result = await new Promise<{ code?: string }>((done) =>
      guardedLookup('localhost', {}, (error) => done({ code: error?.code }))
    )
    expect(result.code).toBe('EADDRNOTALLOWED')
  })

  it('answers another device only when the network is allowed', () => {
    expect(isAllowedPeer('127.0.0.1', false)).toBe(true)
    expect(isAllowedPeer('::1', false)).toBe(true)
    expect(isAllowedPeer('::ffff:127.0.0.1', false)).toBe(true)
    expect(isAllowedPeer('192.0.2.20', false)).toBe(false)
    expect(isAllowedPeer('192.0.2.20', true)).toBe(true)
  })

  it('refuses a host name that is not this PC (DNS rebinding)', () => {
    const own = new Set(['192.0.2.10'])
    expect(isAllowedHost('localhost:8891', false, own)).toBe(true)
    expect(isAllowedHost('127.0.0.1:8891', false, own)).toBe(true)
    expect(isAllowedHost('[::1]:8891', false, own)).toBe(true)
    expect(isAllowedHost('evil.example:8891', false, own)).toBe(false)
    expect(isAllowedHost('evil.example:8891', true, own)).toBe(false)
    expect(isAllowedHost('192.0.2.10:8891', false, own)).toBe(false)
    expect(isAllowedHost('192.0.2.10:8891', true, own)).toBe(true)
    expect(isAllowedHost(undefined, true, own)).toBe(false)
  })

  it('accepts the DeskThing pages and refuses a foreign web page', () => {
    // What the Car Thing sends: its own file:// page and the apps it serves.
    const carThing =
      'Mozilla/5.0 (X11; Linux aarch64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/69.0.3497.128 Safari/537.36'
    const windows =
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36'
    expect(isAllowedOrigin('file://', 'localhost:8891', carThing)).toBe(true)
    // A file opened from this PC's disk in a browser sends file:// too.
    expect(isAllowedOrigin('file://', 'localhost:8891', windows)).toBe(false)
    expect(isAllowedOrigin('file://', 'localhost:8891')).toBe(false)
    expect(isAllowedOrigin('http://localhost:8891', 'localhost:8891')).toBe(true)
    expect(isAllowedOrigin(undefined, 'localhost:8891')).toBe(true)
    expect(isAllowedOrigin('https://other.example', 'localhost:8891')).toBe(false)
    expect(isAllowedOrigin('http://localhost:3000', 'localhost:8891')).toBe(false)
    expect(isAllowedOrigin('null', 'localhost:8891')).toBe(false)
  })

  it('never relays to this PC, a link-local address or a non-web scheme', async () => {
    for (const target of [
      'http://127.0.0.1:9000/',
      'http://localhost:8891/gen/audio/x',
      'http://[::1]/',
      'http://0.0.0.0/',
      'http://169.254.10.20/',
      'http://[::ffff:127.0.0.1]/',
      'http://198.18.0.1/',
      'http://198.19.255.254/',
      'http://192.0.0.170/',
      'file:///C:/example.txt',
      'ftp://example.com/x',
      'http://user:pass@example.com/',
      'not a url'
    ]) {
      expect(await checkProxyTarget(target), target).toBeUndefined()
    }
    // A home media server stays reachable.
    expect(await checkProxyTarget('http://192.168.1.50:8096/cover.jpg')).toBeInstanceOf(URL)
    // Neighbours of the refused ranges stay reachable.
    expect(await checkProxyTarget('http://198.20.0.1/')).toBeInstanceOf(URL)
    expect(await checkProxyTarget('http://192.0.2.1/')).toBeInstanceOf(URL)
  })
})

describe('local server routes', () => {
  it('serves the apps folder to the DeskThing only', async () => {
    const { mkdtempSync, mkdirSync, writeFileSync } = await import('node:fs')
    const { tmpdir } = await import('node:os')
    const express = (await import('express')).default
    const { ExpressServer } = await import(
      '../../../src/main/stores/platforms/websocket/expressWorker'
    )
    const root = mkdtempSync(join(tmpdir(), 'evo-guard-'))
    mkdirSync(join(root, 'apps', 'audio', 'server'), { recursive: true })
    mkdirSync(join(root, 'apps', 'audio', 'images'), { recursive: true })
    writeFileSync(join(root, 'apps', 'audio', 'server', 'index.js'), 'ok')
    writeFileSync(join(root, 'apps', 'audio', 'images', 'cover.png'), 'png')
    const server = new ExpressServer(express(), root, 0)
    server.initializeServer()
    const http = server.getServer()!
    await new Promise<void>((resolve) => (http.listening ? resolve() : http.once('listening', resolve)))
    const address = http.address()
    expect(typeof address === 'object' && address?.address).toBe('127.0.0.1')
    const base = `http://127.0.0.1:${(address as { port: number }).port}`
    try {
      expect((await fetch(`${base}/gen/audio/index.js`)).status).toBe(200)
      expect((await fetch(`${base}/resource/image/audio/cover.png`)).status).toBe(200)
      const foreign = await fetch(`${base}/gen/audio/index.js`, {
        headers: { Origin: 'https://other.example' }
      })
      expect(foreign.status).toBe(403)
      const deskthing = await fetch(`${base}/gen/audio/index.js`, {
        headers: { Origin: 'file://', 'User-Agent': 'Mozilla/5.0 (X11; Linux aarch64) Chrome/69' }
      })
      expect(deskthing.status).toBe(200)
      expect(deskthing.headers.get('access-control-allow-origin')).toBe('file://')
      const relay = await fetch(`${base}/proxy/v1?url=${encodeURIComponent(`${base}/gen/audio/index.js`)}`)
      expect(relay.status).toBe(403)
      const localPage = await fetch(`${base}/gen/audio/index.js`, {
        headers: { Origin: 'file://', 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' }
      })
      expect(localPage.status).toBe(403)
      // The guard answers a foreign page before CORS can name it.
      expect(foreign.headers.get('access-control-allow-origin')).toBeNull()
    } finally {
      await server.shutdown()
    }
  })
})
