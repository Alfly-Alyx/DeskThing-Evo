import { describe, it, expect } from 'vitest'
import { isOpenableExternalUrl } from '@server/utils/externalUrl'

describe('isOpenableExternalUrl', () => {
  it('lets web and mail links through', () => {
    expect(isOpenableExternalUrl('https://github.com/ItsRiprod/DeskThing')).toBe(true)
    expect(isOpenableExternalUrl('http://example.com/')).toBe(true)
    expect(isOpenableExternalUrl('mailto:someone@example.com')).toBe(true)
  })

  it('refuses links that would open or run something on the PC', () => {
    for (const url of [
      'file:///C:/Windows/System32/calc.exe',
      'file://server/share/run.exe',
      'ms-msdt:/id PCWDiagnostic',
      'search-ms:query=x',
      'javascript:alert(1)',
      'C:\\Windows\\notepad.exe',
      '\\\\server\\share',
      'not a url',
      '',
      42,
      undefined
    ]) {
      expect(isOpenableExternalUrl(url)).toBe(false)
    }
  })
})
