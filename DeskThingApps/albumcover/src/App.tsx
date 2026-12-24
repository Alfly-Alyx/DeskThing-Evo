import { useEffect, useRef, useState } from 'react'
import { DeskThing } from '@deskthing/client'
import { AppSettings, DEVICE_CLIENT, SongData } from '@deskthing/types'
import { createArtworkLookup, getArtworkLookupKey, getArtworkLookupParams, getArtworkSourceKey, getArtworkUrl, getClockText, getVisibleArtwork } from './albumCover.js'
import type { ArtworkLookup, ArtworkResult } from '../shared/transit'
import { subscribeToDeskThing } from './subscribeToDeskThing.js'
import AlbumCoverView from './AlbumCoverView'

const noFailures = new Set<string>()

export default function App() {
  const [song, setSong] = useState<SongData | undefined>()
  const [settings, setSettings] = useState<AppSettings | undefined>()
  const [failureState, setFailureState] = useState({ scope: '', urls: noFailures })
  const [clock, setClock] = useState('')
  const [fallbackArtwork, setFallbackArtwork] = useState<{ context: string; url: string | null }>({ context: '', url: null })
  const lookup = useRef<ReturnType<typeof createArtworkLookup> | null>(null)
  const key = getArtworkLookupKey(song)
  const primary = getArtworkUrl(song)
  const scope = getArtworkSourceKey(song)
  const failedUrls = failureState.scope === scope ? failureState.urls : noFailures
  const primaryFailed = primary !== null && failedUrls.has(primary)
  const fallbackEnabled = settings?.localArtworkFallback?.value !== false
  const artworkDirectory = String(settings?.artworkDirectory?.value ?? '')
  const artworkContext = JSON.stringify([scope, fallbackEnabled, artworkDirectory])

  useEffect(() => subscribeToDeskThing(DeskThing, DEVICE_CLIENT, {
    music: setSong,
    settings: setSettings
  }), [])

  useEffect(() => DeskThing.on(DEVICE_CLIENT.TIME, (data) => {
    setClock(getClockText(data.payload))
  }), [])

  useEffect(() => DeskThing.on('artwork_result', (data: ArtworkResult) => {
    lookup.current?.receive(data.payload)
  }), [])

  useEffect(() => {
    if (!fallbackEnabled || key === '\n' || (primary && !primaryFailed)) return
    const input = getArtworkLookupParams(song)
    const current = createArtworkLookup({
      key,
      request: (requestId: string) => DeskThing.send({
        app: 'albumcover', type: 'artwork_lookup', request: 'resolve',
        payload: { ...input, requestId }
      } as ArtworkLookup),
      onResult: (url: string) => {
        // A retried fallback may now be available. Never re-enable the failed
        // primary URL when the fallback succeeds or fails.
        if (url === primary && primaryFailed) {
          current.imageFailed()
          return
        }
        setFailureState(previous => {
          if (previous.scope !== scope || !previous.urls.has(url)) return previous
          const urls = new Set(previous.urls)
          urls.delete(url)
          return { scope, urls }
        })
        setFallbackArtwork({ context: artworkContext, url })
      }
    })
    lookup.current = current
    current.start()
    return () => {
      current.stop()
      if (lookup.current === current) lookup.current = null
    }
  }, [key, primary, primaryFailed, scope, fallbackEnabled, artworkDirectory, artworkContext])

  const artwork = getVisibleArtwork(song, failedUrls,
    fallbackEnabled && fallbackArtwork.context === artworkContext ? fallbackArtwork.url : null)
  return (
    <AlbumCoverView
      song={song}
      settings={settings}
      artwork={artwork}
      clock={clock}
      onArtworkError={() => {
        if (!artwork) return
        setFailureState(previous => ({
          scope,
          urls: new Set([...(previous.scope === scope ? previous.urls : []), artwork])
        }))
        if (artwork !== primary) lookup.current?.imageFailed()
      }}
    />
  )
}
