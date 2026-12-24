import { describe, expect, it } from 'vitest'
import { HIDDEN_LAUNCH_ARGUMENT, isHiddenLaunch } from '../../../src/main/lifecycle/startupMode'

describe('startupMode', () => {
  it('detects the hidden argument added by Windows auto-launch', () => {
    expect(isHiddenLaunch(['DeskThing Evo.exe', HIDDEN_LAUNCH_ARGUMENT])).toBe(true)
  })

  it('accepts Windows argument casing', () => {
    expect(isHiddenLaunch(['DeskThing Evo.exe', '--HIDDEN'])).toBe(true)
  })

  it('keeps a normal manual launch visible', () => {
    expect(isHiddenLaunch(['DeskThing Evo.exe'])).toBe(false)
  })

  it('does not confuse similarly named arguments with silent startup', () => {
    expect(isHiddenLaunch(['DeskThing Evo.exe', '--hidden-window-later'])).toBe(false)
  })
})
