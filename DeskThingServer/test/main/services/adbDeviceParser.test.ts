import { describe, expect, it } from 'vitest'
import { parseDeskThingAdbDevices } from '../../../src/main/stores/platforms/superbird/adbDeviceParser'

describe('parseDeskThingAdbDevices', () => {
  const devices = `List of devices attached
0000TEST0001           device product:spotify-car-thing model:Car_Thing device:evt transport_id:5
192.0.2.10:40203    device product:shiba model:Pixel_8 device:shiba transport_id:1
phone-engineering       device product:phone-dev model:Android_Test device:evt transport_id:3
emulator-5554          offline transport_id:2
`

  it('keeps the DeskThing and ignores Android phones', () => {
    expect(parseDeskThingAdbDevices(devices)).toEqual(['0000TEST0001'])
  })

  it('does not reboot a phone that happens to expose the generic evt device name', () => {
    expect(
      parseDeskThingAdbDevices(
        'phone-engineering device product:phone-dev model:Android_Test device:evt transport_id:3'
      )
    ).toEqual([])
  })

  it('respects the explicit blacklist', () => {
    expect(parseDeskThingAdbDevices(devices, ['0000TEST0001'])).toEqual([])
  })

  it('ignores entries that are not online devices', () => {
    expect(parseDeskThingAdbDevices('serial-1 offline model:Car_Thing')).toEqual([])
  })

  it('requires exact product and model tokens, not matching substrings', () => {
    expect(
      parseDeskThingAdbDevices('phone device product:spotify-car-thing-fake model:Car_Thing')
    ).toEqual([])
    expect(
      parseDeskThingAdbDevices('phone device product:spotify-car-thing model:Car_Thing_Phone')
    ).toEqual([])
  })

  it('refuses duplicate serials, including conflicting phone and DeskThing identities', () => {
    const desk = 'same device product:spotify-car-thing model:Car_Thing transport_id:1'
    expect(() => parseDeskThingAdbDevices(`${desk}\n${desk}`)).toThrow(/duplicate serial/)
    expect(() =>
      parseDeskThingAdbDevices(`${desk}\nsame device product:shiba model:Pixel_8 transport_id:2`)
    ).toThrow(/duplicate serial/)
  })
})
