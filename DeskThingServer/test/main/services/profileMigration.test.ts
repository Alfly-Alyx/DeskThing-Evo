import { describe, expect, it } from 'vitest'
import { EventMode } from '@deskthing/types'
import defaultProfile from '@server/static/defaultProfile'
import {
  EVO_PROFILE_VERSION,
  migrateEvoProfile
} from '@server/services/profiles/profileMigration'

describe('DeskThing Evo profile migration', () => {
  it('replaces the legacy wheel click with short-press mute without losing long press', () => {
    const legacyProfile = structuredClone(defaultProfile)
    legacyProfile.version = '0.11.0'
    legacyProfile.mapping!.mapping.Enter = {
      [EventMode.KeyDown]: {
        id: 'wheel',
        source: 'server',
        enabled: true
      },
      [EventMode.PressLong]: {
        id: 'skip',
        source: 'server',
        enabled: true
      }
    }
    legacyProfile.mapping!.actions = legacyProfile.mapping!.actions!.filter(
      (action) => action.id !== 'mute'
    )
    for (const reference of Object.values(legacyProfile.mapping!.mapping.Scroll)) {
      if (reference) reference.value = '15'
    }

    const result = migrateEvoProfile(legacyProfile)

    expect(result.changed).toBe(true)
    expect(result.profile.version).toBe(EVO_PROFILE_VERSION)
    expect(result.profile.mapping?.mapping.Enter[EventMode.KeyDown]).toBeUndefined()
    expect(result.profile.mapping?.mapping.Enter[EventMode.PressShort]?.id).toBe('mute')
    expect(result.profile.mapping?.mapping.Enter[EventMode.PressLong]?.id).toBe('skip')
    expect(result.profile.mapping?.actions?.some((action) => action.id === 'mute')).toBe(true)
    expect(
      Object.values(result.profile.mapping!.mapping.Scroll).every(
        (reference) => reference?.value === '2'
      )
    ).toBe(true)
    expect(
      result.profile.mapping?.actions
        ?.filter((action) => action.id === 'volup' || action.id === 'voldown')
        .every((action) => action.value === '2')
    ).toBe(true)
    expect(legacyProfile.mapping?.mapping.Enter[EventMode.KeyDown]?.id).toBe('wheel')
  })

  it('leaves an already migrated profile unchanged', () => {
    const result = migrateEvoProfile(defaultProfile)

    expect(result.changed).toBe(false)
    expect(result.profile).toBe(defaultProfile)
  })
})
