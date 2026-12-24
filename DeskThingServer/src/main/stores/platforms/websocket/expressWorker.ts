import express, { NextFunction, Request, Response } from 'express'
import cors from 'cors'
import { Server } from 'node:http'
import { join } from 'node:path'
import fs from 'node:fs'
import { readFile } from 'node:fs/promises'
import {
  ClientConnectionMethod,
  ClientDeviceType,
  ClientManifest,
  ClientPlatformIDs
} from '@deskthing/types'
import EventEmitter from 'node:events'
import {
  IMAGE_FILE,
  RELAYED_HEADERS,
  fetchProxyTarget,
  isAllowedHost,
  isAllowedOrigin,
  isAllowedPeer,
  safeJoin
} from './httpGuards'

type ExpressServerEvents = {
  'client-connected': [ClientManifest]
}

const getRouteParam = (value: string | string[]): string =>
  Array.isArray(value) ? (value[0] ?? '') : value

export class ExpressServer extends EventEmitter<ExpressServerEvents> {
  private app: express.Application
  private server: Server | null = null
  private userDataPath: string
  private port: number
  private allowNetwork: boolean

  constructor(
    expressApp: express.Application,
    userDataPath: string,
    port: number,
    allowNetwork = false
  ) {
    super()
    this.app = expressApp
    this.port = port
    this.userDataPath = userDataPath
    this.allowNetwork = allowNetwork
  }

  public initializeServer(): void {
    // Who may talk to this server: this PC (the Car Thing comes through ADB),
    // other devices only when allowed, and never a foreign web page.
    this.app.use((req, res, next) => {
      if (
        !isAllowedPeer(req.socket.remoteAddress, this.allowNetwork) ||
        !isAllowedHost(req.headers.host, this.allowNetwork) ||
        !isAllowedOrigin(req.headers.origin, req.headers.host, req.headers['user-agent'])
      ) {
        res.status(403).send('Forbidden')
        return
      }
      next()
    })
    // Answers readable only by the pages the guard above accepted.
    this.app.use(
      cors((req, callback) => {
        const origin = req.headers.origin
        const allowed =
          !!origin && isAllowedOrigin(origin, req.headers.host, req.headers['user-agent'])
        callback(null, { origin: allowed ? origin : false })
      })
    )
    this.app.use(express.json())

    this.app.use((req, _res, next) => {
      console.log(`[ExpressWorker.${req.method}]: ${req.url}`)
      next()
    })
    this.setupAppRoutes()
    this.setupResourceRoutes()
    this.setupProxyRoutes()

    this.app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
      console.error('Express error:', err)
      res.status(500).send('Server error')
    })

    // Only this PC unless other devices are allowed.
    this.server = this.allowNetwork
      ? this.app.listen(this.port)
      : this.app.listen(this.port, '127.0.0.1')

    this.setupClientRoutes()

    // Default all routes to / as a fallback
    this.app.get('/', (_req, res) => {
      res.redirect('/client/')
    })
  }

  public getServer(): Server | null {
    return this.server
  }

  public getApp(): express.Application {
    return this.app
  }

  private setupClientRoutes(): void {
    const webAppDir = join(this.userDataPath, 'webapp')

    this.app.get('/manifest.json', (_req, res) => {
      res.redirect('/client/manifest.json')
    })

    this.app.get('/client/manifest.json', async (req: Request, res: Response) => {
      const manifestPath = join(webAppDir, 'manifest.json')
      const clientIp = req.hostname

      console.log('Got a request to /client/manifest.json')

      try {
        if (!fs.existsSync(manifestPath)) {
          console.error(`Manifest file not found at: ${manifestPath}`)
          res.status(404).send('manifest.json not found. Do you have a client installed?')
          return
        }

        const manifestContent = await readFile(manifestPath, 'utf8')
        const manifest = JSON.parse(manifestContent) as ClientManifest

        manifest.context = getDeviceType(req.headers['user-agent'], clientIp, this.port)

        manifest.connectionId = crypto.randomUUID()

        this.emit('client-connected', manifest)

        console.log('Sending manifest:', manifest)
        res.type('application/json').json(manifest)
        return
      } catch (error) {
        console.error('Error reading manifest:', error)
        res.status(404).send('manifest.json not found. Do you have a client installed?')
      }
    })

    if (fs.existsSync(webAppDir)) {
      this.app.use(
        '/client',
        express.static(webAppDir, {
          index: 'index.html',
          extensions: ['html', 'htm']
        })
      )
    }

    this.app.get('/client/*', (_req, res) => {
      const indexPath = join(webAppDir, 'index.html')
      if (fs.existsSync(indexPath)) {
        res.sendFile(indexPath)
      } else {
        res.status(404).send('App not found')
      }
    })

    // this.app.get('/client/', (req, res) => {
    //   const indexPath = join(this.userDataPath, 'webapp', 'index.html')
    //   if (fs.existsSync(indexPath)) {
    //     res.sendFile(indexPath)
    //   } else {
    //     res.status(404).send('Index file not found')
    //   }
    // })
  }

  private setupAppRoutes(): void {
    this.app.use('/app/:appName', (req: Request, res: Response, next: NextFunction) => {
      const appName = getRouteParam(req.params.appName)
      const appPath = safeJoin(join(this.userDataPath, 'apps'), appName, 'client')
      const legacyAppPath = safeJoin(join(this.userDataPath, 'apps'), appName)
      if (!appPath || !legacyAppPath || !appName || appName.includes('/') || appName.includes('\\')) {
        res.status(404).send('App not found')
        return
      }

      if (fs.existsSync(appPath)) {
        express.static(appPath, {
          index: 'index.html',
          extensions: ['html', 'htm']
        })(req, res, next)
      } else if (fs.existsSync(legacyAppPath)) {
        express.static(legacyAppPath, {
          index: 'index.html',
          extensions: ['html', 'htm']
        })(req, res, next)
      } else {
        res.status(404).json({
          error: 'App content not found',
          message: 'The app exists but its content could not be located'
        })
      }
    })

    this.app.get('/app/:appName/*', async (req: Request, res: Response, next: NextFunction) => {
      const appName = getRouteParam(req.params.appName)
      const appPath = safeJoin(join(this.userDataPath, 'apps'), appName, 'client')
      const legacyAppPath = safeJoin(join(this.userDataPath, 'apps'), appName)
      if (!appPath || !legacyAppPath || !appName || appName.includes('/') || appName.includes('\\')) {
        return res.status(404).send('App not found')
      }

      if (fs.existsSync(appPath)) {
        console.log('Returning app path')
        return express.static(appPath)(req, res, next)
      } else if (fs.existsSync(legacyAppPath)) {
        console.log('Returning legacy app path')
        return express.static(legacyAppPath)(req, res, next)
      } else {
        return res.status(404).json({
          error: 'App content not found',
          message: 'The app exists but its content could not be located'
        })
      }
    })
  }

  private setupResourceRoutes(): void {
    const baseAppPath = join(this.userDataPath, 'apps')

    // Icons only: the apps folder also holds each app's code and data.
    const imagesOnly = (req: Request, res: Response, next: NextFunction): void => {
      if (!IMAGE_FILE.test(req.path)) {
        res.status(404).send('Not found')
        return
      }
      next()
    }
    this.app.use('/icons', imagesOnly)
    this.app.use('/resource/icons', imagesOnly)

    // Serve icons dynamically based on the URL
    this.app.use(
      '/icons',
      express.static(baseAppPath, {
        maxAge: '1d',
        immutable: true,
        etag: true,
        lastModified: true
      })
    )

    this.app.use(
      '/resource/icons',
      express.static(baseAppPath, {
        maxAge: '1d',
        immutable: true,
        etag: true,
        lastModified: true
      })
    )

    this.app.get('/resource/image/:appName/:imageName', async (req: Request, res: Response) => {
      const appName = getRouteParam(req.params.appName)
      const imageName = getRouteParam(req.params.imageName)

      if (!imageName) {
        res.status(400).send('Image name is required')
        return
      }

      const imagePath = safeJoin(join(baseAppPath, appName, 'images'), imageName)
      const appFolder = safeJoin(baseAppPath, appName)

      if (imagePath && appFolder && IMAGE_FILE.test(imagePath) && fs.existsSync(imagePath)) {
        res.sendFile(imagePath)
      } else {
        res.status(404).send('Image not found')
      }
    })

    this.app.get('/resource/thumbnail/:id', (req: Request, res: Response) => {
      const thumbnailId = getRouteParam(req.params.id)
      const thumbnailsDir = join(this.userDataPath, 'thumbnails')
      const thumbnailPath = safeJoin(thumbnailsDir, thumbnailId)
      if (!thumbnailPath) {
        res.status(404).send('Thumbnail not found')
        return
      }

      // Add .jpg extension if not present
      const fullPath = thumbnailPath.endsWith('.jpg') ? thumbnailPath : `${thumbnailPath}.jpg`

      if (fs.existsSync(fullPath)) {
        res.sendFile(fullPath, {
          maxAge: '1d',
          immutable: true,
          etag: true,
          lastModified: true
        })
      } else {
        res.status(404).send('Thumbnail not found')
      }
    })

    this.app.get('/resource/task/:appName/:id', (req: Request, res: Response) => {
      const stepId = getRouteParam(req.params.id)
      const appName = getRouteParam(req.params.appName)
      const appFolder = safeJoin(join(this.userDataPath, 'apps'), appName)
      const stepImgPath = appFolder && safeJoin(join(appFolder, 'images', 'tasks'), stepId)
      if (!stepImgPath) {
        res.status(404).send('Step image not found')
        return
      }

      // Add .jpg extension if not present
      const fullPath = stepImgPath.endsWith('.jpg') ? stepImgPath : `${stepImgPath}.jpg`

      if (fs.existsSync(fullPath)) {
        console.log('Returning step image:', fullPath)
        res.sendFile(fullPath, {
          maxAge: '1d',
          immutable: true,
          etag: true,
          lastModified: true
        })
      } else {
        console.error('Step image not found:', fullPath)
        res.status(404).send('Step image not found')
      }
    })

    this.app.get('/gen/:appName/*', (req, res) => {
      const appName = getRouteParam(req.params.appName)
      const filePath = getRouteParam(req.params[0])

      const appFolder = safeJoin(baseAppPath, appName)
      const appPath = appFolder && safeJoin(appFolder, 'server')
      const fullPath = appPath && safeJoin(appPath, filePath)

      if (appPath && fullPath && fs.existsSync(appPath)) {
        console.log('Returning file path', fullPath, req.url)
        res.sendFile(fullPath, {
          maxAge: '1d',
          immutable: true,
          etag: true,
          lastModified: true
        })
      } else {
        res.status(404).json({
          error: 'Server content not found',
          message: 'Ensure client is on version v0.10.0 or later'
        })
        return
      }
    })
  }

  private setupProxyRoutes(): void {
    this.app.get('/proxy/fetch/:url(*)', async (req: Request, res: Response) => {
      try {
        const url = decodeURIComponent(getRouteParam(req.params.url))

        const response = await fetchProxyTarget(url)
        if (!response) {
          res.status(403).send('Address not allowed')
          return
        }
        const contentType = response.headers.get('content-type')

        if (contentType) {
          res.setHeader('Content-Type', contentType)
        }

        if (response.body) {
          const reader = response.body.getReader()

          while (true) {
            const { done, value } = await reader.read()
            if (done) break
            res.write(value)
          }

          res.end()
        } else {
          res.sendStatus(204)
        }
      } catch (error) {
        console.log('Error fetching resource', error)
        res.status(500).send('Error fetching resource')
      }
    })

    // General-purpose proxy that can handle any content type
    this.app.get('/proxy/v1', async (req: Request, res: Response) => {
      try {
        const url = req.query.url as string

        if (!url) {
          res.status(400).send('Missing url query parameter')
          return
        }

        console.log('Proxying resource from:', url)

        const response = await fetchProxyTarget(url)
        if (!response) {
          res.status(403).send('Address not allowed')
          return
        }

        if (!response.ok) {
          res.status(response.status).send(`Upstream resource responded with ${response.status}`)
          return
        }

        // Only the headers that describe the resource (no cookies, no CORS
        // or security headers of the upstream site).
        for (const key of RELAYED_HEADERS) {
          const value = response.headers.get(key)
          if (value) res.setHeader(key, value)
        }

        if (!response.body) {
          res.sendStatus(204)
          return
        }

        // Stream the response directly to the client
        const reader = response.body.getReader()

        while (true) {
          const { done, value } = await reader.read()
          if (done) break
          res.write(value)
        }

        res.end()
      } catch (error) {
        console.error('Error proxying resource:', error)
        res
          .status(500)
          .send(
            `Error fetching resource: ${error instanceof Error ? error.message : String(error)}`
          )
      }
    })
  }

  public shutdown(): Promise<void> {
    return new Promise((resolve) => {
      if (this.server) {
        this.server.close(() => resolve())
      } else {
        resolve()
      }
    })
  }
}

const getDeviceType = (userAgent: string | undefined, ip, port): ClientDeviceType => {
  if (!userAgent) {
    return {
      method: ClientConnectionMethod.LAN,
      ip,
      port,
      id: ClientPlatformIDs.Unknown,
      name: 'unknown'
    }
  }

  userAgent = userAgent.toLowerCase()

  const deviceMap = {
    // Desktops
    linux: { id: ClientPlatformIDs.Desktop, name: 'linux' },
    win: { id: ClientPlatformIDs.Desktop, name: 'windows' },
    mac: { id: ClientPlatformIDs.Desktop, name: 'mac' },
    chromebook: { id: ClientPlatformIDs.Desktop, name: 'chromebook' },

    // Tablets
    ipad: { id: ClientPlatformIDs.Tablet, name: 'tablet' },
    webos: { id: ClientPlatformIDs.Tablet, name: 'webos' },
    kindle: { id: ClientPlatformIDs.Tablet, name: 'kindle' },

    // Mobile
    iphone: { id: ClientPlatformIDs.Iphone, name: 'iphone' },
    'firefox os': { id: ClientPlatformIDs.Iphone, name: 'firefox-os' },
    blackberry: { id: ClientPlatformIDs.Iphone, name: 'blackberry' },
    'windows phone': { id: ClientPlatformIDs.Iphone, name: 'windows-phone' }
  }

  // Special case for Android
  if (userAgent.includes('android')) {
    return {
      method: ClientConnectionMethod.LAN,
      ip,
      port,
      id: userAgent.includes('mobile') ? ClientPlatformIDs.Iphone : ClientPlatformIDs.Tablet,
      name: userAgent.includes('mobile') ? 'android' : 'tablet'
    }
  }

  // Find matching device from map
  const matchedDevice = Object.entries(deviceMap).find(([key]) => userAgent.includes(key))
  if (matchedDevice) {
    return { method: ClientConnectionMethod.LAN, ip, port, ...matchedDevice[1] }
  }

  // Default to unknown
  return {
    method: ClientConnectionMethod.LAN,
    ip,
    port,
    id: ClientPlatformIDs.Unknown,
    name: 'unknown'
  }
}
