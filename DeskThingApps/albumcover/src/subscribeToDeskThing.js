/**
 * Subscribe before requesting initial data. An older request must not replace a
 * newer event, and an unmounted view must not retain listeners or accept data.
 */
export function subscribeToDeskThing(sdk, events, receive, reportError = console.warn) {
  let active = true
  let musicRevision = 0
  let settingsRevision = 0
  const stopMusic = sdk.on(events.MUSIC, (data) => {
    if (!active) return
    musicRevision++
    receive.music(data.payload)
  })
  const stopSettings = sdk.on(events.SETTINGS, (data) => {
    if (!active) return
    settingsRevision++
    receive.settings(data.payload)
  })

  const initialMusicRevision = musicRevision
  const initialSettingsRevision = settingsRevision
  Promise.resolve().then(() => sdk.getMusic()).then((music) => {
    if (active && musicRevision === initialMusicRevision) receive.music(music)
  }).catch((error) => { if (active) reportError('Album Cover: music unavailable', error) })
  Promise.resolve().then(() => sdk.getSettings()).then((settings) => {
    if (active && settingsRevision === initialSettingsRevision) receive.settings(settings)
  }).catch((error) => { if (active) reportError('Album Cover: settings unavailable; using cover mode', error) })

  return () => {
    active = false
    stopMusic()
    stopSettings()
  }
}
