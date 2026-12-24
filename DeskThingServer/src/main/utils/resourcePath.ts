import { app } from 'electron'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import logger from './logger'

export const getResourcesPath = (...pathSegments: string[]): string => {
  // In development
  if (process.env.NODE_ENV === 'development') {
    return join(process.cwd(), 'resources', ...pathSegments)
  }

  // In production app.getAppPath() is already inside Electron's resources
  // directory (for example .../resources/app.asar on Windows). Adding another
  // "resources" segment produced .../resources/resources/app.asar.unpacked.
  const resourcesRoot = process.resourcesPath || dirname(app.getAppPath())
  const path = join(resourcesRoot, 'app.asar.unpacked', 'resources', ...pathSegments)

  if (!existsSync(path)) {
    logger.warn(`Resources path not found: ${path}`, {
      function: 'getResourcesPath'
    })
  }

  return path
}
