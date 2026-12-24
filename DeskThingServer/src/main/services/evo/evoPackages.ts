import { app } from 'electron'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { gte, valid } from 'semver'

export const EVO_VERSION = '0.13.33'
export const EVO_AUDIO_VERSION = '0.13.58'
export const EVO_VINYLPLAYER_VERSION = '0.13.14'
export const EVO_CLIENT_ARCHIVE = `deskthing-evo-client-v${EVO_VERSION}.zip`
export const EVO_AUDIO_ARCHIVE = `audio-v${EVO_AUDIO_VERSION}.zip`
export const EVO_VINYLPLAYER_ARCHIVE = `vinylplayer-v${EVO_VINYLPLAYER_VERSION}.zip`
export const EVO_FLASH_DRIVER = 'CTDrvInst.exe'
export const EVO_CLIENT_SHA256 = '691bdb68da6dafd18103d88f5c767f2ef02bae3cbceec08addd7a05ad2c481b1'
export const EVO_AUDIO_SHA256 = '09de774e24c3ba7def7cca725eac26a8c899418ba4c073d6c0ed2e5f8d2dd0d4'
export const EVO_VINYLPLAYER_SHA256 =
  '419c949fef80a13a1562823f4b82575c190ac530a06867b662d2a43755b3a4e6'
export const EVO_FLASH_DRIVER_SHA256 =
  '7b2dc4200a9d083e6439c13650958f662e63f079bb40bd36880fc8cf0cdf5b3e'

export function getBundledEvoPackage(filename: string, expectedSha256: string): string | undefined {
  const candidates = app.isPackaged
    ? [join(process.resourcesPath, 'evo-packages', filename)]
    : [
        join(app.getAppPath(), 'resources', 'evo', filename),
        join(process.cwd(), 'resources', 'evo', filename)
      ]

  const packagePath = candidates.find((candidate) => existsSync(candidate))
  if (!packagePath) return undefined

  const actualSha256 = createHash('sha256').update(readFileSync(packagePath)).digest('hex')
  return actualSha256 === expectedSha256 ? packagePath : undefined
}

export function isEvoVersionReady(
  version: string | undefined,
  requiredVersion = EVO_VERSION
): boolean {
  return Boolean(version && valid(version) && gte(version, requiredVersion))
}
