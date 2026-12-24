import {
  isParsedAdbServerKill,
  parseAdbCommand,
  readDeskThingInventory,
  selectDeskThings
} from '../../../services/adbIsolationPolicy'

export const isAdbServerKillCommand = (command: string): boolean => {
  try {
    return isParsedAdbServerKill(parseAdbCommand(command))
  } catch {
    return false
  }
}

export const hasListeningTcpPort = (response: string, port: number): boolean => {
  const portHex = port.toString(16).toUpperCase().padStart(4, '0')

  return response.split(/\r?\n/).some((line) => {
    const fields = line.trim().split(/\s+/)
    return fields.length >= 4 && fields[1].endsWith(`:${portHex}`) && fields[3] === '0A'
  })
}

/**
 * Extract only physical Spotify Car Thing / DeskThing devices from
 * `adb devices -l`. Android phones can expose ADB over Wi-Fi at the same time;
 * they must never receive DeskThing reverse-port or filesystem commands.
 */
export const parseDeskThingAdbDevices = (
  response: string,
  blacklist: readonly string[] = []
): string[] =>
  selectDeskThings(readDeskThingInventory(response, false), undefined, blacklist).map(
    (device) => device.serial
  )
