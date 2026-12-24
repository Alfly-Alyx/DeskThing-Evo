import { DeskThing } from '@deskthing/server'
import { AppSettings, DESKTHING_EVENTS, SETTING_TYPES } from '@deskthing/types'
import { join } from 'node:path'
import { artworkKey, findLocalArtwork } from './artworkFallback.mjs'
import { findJriverArtwork } from './jriverArtwork.mjs'
import { createArtworkResolver } from './artworkResolver.mjs'
import { pruneArtworkCache } from './artworkCache.mjs'
import type { ArtworkLookup, ArtworkResult } from '../shared/transit'

const settings: AppSettings = {
  imageFit: {
    id: 'imageFit',
    label: 'Affichage de la pochette',
    description: 'Remplir recadre au centre. Image entière conserve toute la pochette.',
    type: SETTING_TYPES.SELECT,
    value: 'cover',
    options: [
      { value: 'cover', label: 'Remplir — recadrage centré' },
      { value: 'contain', label: 'Image entière — sans recadrage' }
    ]
  },
  localArtworkFallback: {
    id: 'localArtworkFallback',
    label: 'Chercher une pochette locale si la source audio n’en fournit pas',
    description: 'Sous Windows, récupère la pochette du morceau dans JRiver, y compris les images intégrées aux fichiers.',
    type: SETTING_TYPES.BOOLEAN,
    value: true
  },
  artworkDirectory: {
    id: 'artworkDirectory',
    label: 'Dossier local de pochettes (facultatif)',
    description: 'Chemin absolu sur le PC. Vide, le dossier JRiver est détecté automatiquement.',
    type: SETTING_TYPES.STRING,
    value: ''
  }
}

let currentSettings: AppSettings = settings
const imageDirectory = join(__dirname, '../images')
// Covers not shown for six hours are removed; a track played again keeps its cover.
const CACHE_MAX_AGE_MS = 6 * 60 * 60 * 1000
let pruneTimer: ReturnType<typeof setInterval> | undefined
const resolveArtwork = createArtworkResolver({
  imageDirectory,
  findJriver: findJriverArtwork,
  findLocal: findLocalArtwork
})

async function pruneCovers() {
  try {
    await pruneArtworkCache({
      imageDirectory, maxAgeMs: CACHE_MAX_AGE_MS, keep: [resolveArtwork.lastServedPath()]
    })
  } catch (error) {
    console.warn('Album Cover : nettoyage des pochettes impossible', error)
  }
}

DeskThing.on(DESKTHING_EVENTS.START, async () => {
  await DeskThing.initSettings(settings)
  currentSettings = { ...settings, ...await DeskThing.getSettings() }
  if (pruneTimer) clearInterval(pruneTimer)
  pruneTimer = setInterval(() => { void pruneCovers() }, 60 * 60 * 1000)
  void pruneCovers()
})

DeskThing.on(DESKTHING_EVENTS.STOP, () => {
  if (pruneTimer) clearInterval(pruneTimer)
  pruneTimer = undefined
})

DeskThing.on(DESKTHING_EVENTS.SETTINGS, event => {
  currentSettings = { ...currentSettings, ...event.payload }
})

DeskThing.on('artwork_lookup', async (event: ArtworkLookup) => {
  const key = artworkKey(event.payload)
  let url: string | null = null
  try {
    url = await resolveArtwork(event.payload, currentSettings)
  } catch (error) {
    console.warn('Album Cover : recherche locale de pochette impossible', error)
  }
  DeskThing.send({
    type: 'artwork_result', request: 'resolved', clientId: event.clientId,
    payload: { key, url, requestId: event.payload.requestId }
  } as ArtworkResult)
})
