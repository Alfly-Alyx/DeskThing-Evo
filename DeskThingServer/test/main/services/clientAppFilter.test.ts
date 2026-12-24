import { describe, expect, it } from 'vitest'
import { App, TagTypes } from '@deskthing/types'
import { isClientVisibleApp } from '../../../src/main/services/apps/clientAppFilter'

const appWithTags = (tags: TagTypes[]): App =>
  ({
    name: 'test',
    manifest: { tags }
  }) as App

describe('isClientVisibleApp', () => {
  it('hides a background-only audio source', () => {
    expect(isClientVisibleApp(appWithTags([TagTypes.AUDIO_SOURCE]))).toBe(false)
  })

  it('keeps an audio source that also provides a web app', () => {
    expect(isClientVisibleApp(appWithTags([TagTypes.AUDIO_SOURCE, TagTypes.WEB_APP_ONLY]))).toBe(
      true
    )
  })

  it('hides utility-only apps and keeps regular web apps', () => {
    expect(isClientVisibleApp(appWithTags([TagTypes.UTILITY_ONLY]))).toBe(false)
    expect(isClientVisibleApp(appWithTags([TagTypes.WEB_APP_ONLY]))).toBe(true)
  })
})
