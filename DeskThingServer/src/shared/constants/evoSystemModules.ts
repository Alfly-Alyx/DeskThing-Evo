import { App, TagTypes } from '@deskthing/types'

export const EVO_SYSTEM_AUDIO_ID = 'audio'

export const isEvoSystemModule = (appId: string): boolean => appId === EVO_SYSTEM_AUDIO_ID

export const isAudioSourceModule = (app: Pick<App, 'manifest'>): boolean => {
  const tags = app.manifest?.tags ?? []
  return Boolean(app.manifest?.isAudioSource || tags.includes(TagTypes.AUDIO_SOURCE))
}

/** Sources without a DeskThing web view are managed separately from apps. */
export const isSourceOnlyModule = (app: Pick<App, 'manifest'>): boolean => {
  const tags = app.manifest?.tags ?? []
  return isAudioSourceModule(app) && !tags.includes(TagTypes.WEB_APP_ONLY)
}
