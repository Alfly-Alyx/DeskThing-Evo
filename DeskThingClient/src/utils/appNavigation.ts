import { ActionReference, App, TagTypes } from '@deskthing/types'

export const SystemApps = [
  'nowplaying',
  'developer',
  'landing',
  'preferences',
  'settings',
  'utility',
  'dashboard',
  'clock'
]

/** Run one declared app action when its tile or physical shortcut is selected. */
export function getAppLaunchAction(app?: App): ActionReference | undefined {
  const actionId = (app?.manifest as (App['manifest'] & { launchAction?: unknown }) | undefined)
    ?.launchAction
  if (typeof actionId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(actionId)) {
    return undefined
  }
  return { id: actionId, source: app.name, enabled: true }
}

const isAvailableAppView = (app: App): boolean => {
  const tags = app.manifest?.tags ?? []
  return app.enabled &&
    !tags.includes(TagTypes.UTILITY_ONLY) &&
    (!tags.includes(TagTypes.AUDIO_SOURCE) || tags.includes(TagTypes.WEB_APP_ONLY))
}

export const getVisibleApps = (apps: App[]): App[] => apps.filter(isAvailableAppView)

/** The server already orders this list for the tray and physical app buttons. */
export function getUnavailableAppFallback(
  currentView: string,
  apps: App[],
  appsLoaded: boolean
): App | undefined {
  // An empty initial store is not evidence that a saved app was uninstalled.
  if (!appsLoaded || !currentView || SystemApps.includes(currentView)) return undefined
  if (apps.some((app) => app.name === currentView && isAvailableAppView(app))) return undefined

  return apps.find(isAvailableAppView) || {
    name: 'dashboard',
    enabled: true,
    running: true,
    timeStarted: 0,
    prefIndex: 0
  }
}
