import { ActionReference, ButtonMappingStructure, DeskThingProfile, EventMode } from '@deskthing/types'
import { defaultMappingProfile } from '@server/static/defaultButtons'
import {
  defaultConfig,
  EvoClientConfigurations
} from '@server/static/defaultConfig'

export const EVO_PROFILE_VERSION = '0.13.15'

export const migrateEvoProfile = (
  profile: DeskThingProfile
): { profile: DeskThingProfile; changed: boolean } => {
  const currentMapping = profile.mapping
  const currentEnter = currentMapping?.mapping?.Enter
  const currentScroll = currentMapping?.mapping?.Scroll
  const currentShortPress = currentEnter?.[EventMode.PressShort]
  const legacyKeyDown = currentEnter?.[EventMode.KeyDown]
  const hasMuteAction = currentMapping?.actions?.some(
    (action) => action.id === 'mute' && action.source === 'server'
  )
  const needsVersionUpdate =
    profile.id === 'default-profile' && profile.version !== EVO_PROFILE_VERSION
  const hasGradualVolume = [
    EventMode.ScrollUp,
    EventMode.ScrollDown,
    EventMode.ScrollLeft,
    EventMode.ScrollRight
  ].every((mode) => currentScroll?.[mode]?.value === '2')
  const currentClientConfig = profile.clientConfig as EvoClientConfigurations | undefined
  const hasPlaybackControlsStyle =
    currentClientConfig?.evoPlaybackControlsStyle === 'photo' ||
    currentClientConfig?.evoPlaybackControlsStyle === 'legacy'

  const needsMigration =
    needsVersionUpdate ||
    !currentMapping ||
    currentShortPress?.id !== 'mute' ||
    currentShortPress?.source !== 'server' ||
    legacyKeyDown?.id === 'wheel' ||
    !hasMuteAction ||
    !hasGradualVolume ||
    !hasPlaybackControlsStyle

  if (!needsMigration) return { profile, changed: false }

  const muteReference: ActionReference = {
    id: 'mute',
    source: 'server',
    enabled: true
  }
  const updatedEnter: ButtonMappingStructure[string] = {
    ...(currentEnter || {}),
    [EventMode.PressShort]: muteReference
  }

  // Old profiles opened the selection wheel as soon as Enter went down. That
  // consumes the physical click before the short-press mute action can run.
  if (updatedEnter[EventMode.KeyDown]?.id === 'wheel') {
    delete updatedEnter[EventMode.KeyDown]
  }

  const defaultMuteAction = defaultMappingProfile.actions?.find(
    (action) => action.id === 'mute' && action.source === 'server'
  )
  const defaultVolumeActions = (defaultMappingProfile.actions || []).filter(
    (action) =>
      action.source === 'server' && (action.id === 'volup' || action.id === 'voldown')
  )
  const retainedActions = (currentMapping?.actions || []).filter(
    (action) =>
      !(
        action.source === 'server' &&
        (action.id === 'mute' || action.id === 'volup' || action.id === 'voldown')
      )
  )

  return {
    changed: true,
    profile: {
      ...profile,
      version: EVO_PROFILE_VERSION,
      clientConfig: {
        ...(profile.clientConfig || defaultConfig),
        evoPlaybackControlsStyle: currentClientConfig?.evoPlaybackControlsStyle || 'photo'
      } as EvoClientConfigurations,
      mapping: {
        ...(currentMapping || defaultMappingProfile),
        mapping: {
          ...(currentMapping?.mapping || defaultMappingProfile.mapping),
          Enter: updatedEnter,
          Scroll: structuredClone(defaultMappingProfile.mapping.Scroll)
        },
        keys: currentMapping?.keys || defaultMappingProfile.keys,
        actions: defaultMuteAction
          ? [
              ...retainedActions,
              ...defaultVolumeActions.map((action) => ({ ...action })),
              { ...defaultMuteAction }
            ]
          : [...retainedActions, ...defaultVolumeActions.map((action) => ({ ...action }))]
      }
    }
  }
}
