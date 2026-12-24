import { createDeskThing } from '@deskthing/server'
import { APP_REQUESTS, AppSettings, DESKTHING_EVENTS, SETTING_TYPES } from '@deskthing/types'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { takeScreenshot } from './capture.mjs'
import type { ToScreenshot, FromScreenshot } from '../shared/transit'

const DeskThing = createDeskThing<ToScreenshot, FromScreenshot>()
const defaults: AppSettings = {
  outputDirectory: {
    id: 'outputDirectory', type: SETTING_TYPES.STRING,
    label: 'Dossier des captures sur le PC', value: join(homedir(), 'Pictures', 'DeskThingCaptures'),
    description: 'Chemin absolu. Le dossier sera créé si nécessaire ; aucun fichier existant ne sera remplacé.'
  },
  delaySeconds: {
    id: 'delaySeconds', type: SETTING_TYPES.NUMBER, label: 'Délai avant capture (secondes)',
    value: 3, min: 0, max: 30, step: 1,
    description: 'Permet de revenir à l’application à photographier. Une action de bouton capture aussi sans ouvrir cette page.'
  },
  deviceSerial: {
    id: 'deviceSerial', type: SETTING_TYPES.STRING, label: 'DeskThing à capturer (facultatif)', value: '',
    description: 'Numéro ADB exact, utile si plusieurs DeskThing sont connectés. L’identité Car Thing est toujours vérifiée.'
  },
  connectionMode: {
    id: 'connectionMode', type: SETTING_TYPES.SELECT, label: 'Connexion existante', value: 'evo',
    options: [{ value: 'auto', label: 'Automatique — EVO, puis DeskThing standard s’il n’y en a pas' },
      { value: 'evo', label: 'EVO uniquement — serveur isolé' },
      { value: 'standard', label: 'DeskThing standard uniquement' }],
    description: 'Aucun serveur ADB ne sera démarré, arrêté ou remplacé.'
  },
  adbPort: {
    id: 'adbPort', type: SETTING_TYPES.STRING, label: 'Port ADB personnalisé (facultatif)', value: '',
    description: 'Laisser vide normalement. Sinon, seul ce serveur déjà actif sur 127.0.0.1 sera interrogé.'
  }
}

let settings: AppSettings = defaults
let pending: AbortController | undefined
let started = false

function status(message: string, busy: boolean, clientId?: string) {
  DeskThing.send({ type: 'capture_status', request: 'update', clientId, payload: { message, busy } })
  if (!busy) console.log(message)
}

async function capture(clientId?: string) {
  if (!started) return status('Screenshot démarre ; réessayez dans un instant.', false, clientId)
  if (pending) return status('Une capture est déjà en cours.', true, clientId)
  const controller = new AbortController()
  pending = controller
  const timeout = setTimeout(() => controller.abort(), 60000)
  try {
    const seconds = Number(settings.delaySeconds?.value)
    if (!Number.isFinite(seconds) || seconds < 0 || seconds > 30) throw new Error('Le délai doit être compris entre 0 et 30 secondes.')
    status(seconds ? `Capture dans ${seconds} seconde(s) : revenez à l’écran souhaité.` : 'Capture en cours…', true, clientId)
    await delay(seconds * 1000, undefined, { signal: controller.signal })
    const response = await DeskThing.fetch(
      { type: APP_REQUESTS.GET, request: 'connections' },
      { type: DESKTHING_EVENTS.CLIENT_STATUS, request: 'connections' },
      undefined, 2000
    )
    if (!response || !Array.isArray(response.payload)) throw new Error('Le serveur ne fournit pas la liste des clients ; mettez DeskThing à jour.')
    const preferredSerial = String(settings.deviceSerial?.value ?? '').trim()
    // A configured serial chooses the target explicitly. Otherwise the triggering client wins.
    const result = await takeScreenshot(response.payload, {
      clientId: preferredSerial ? '' : clientId ?? '', preferredSerial,
      mode: String(settings.connectionMode?.value ?? 'auto'),
      customPort: String(settings.adbPort?.value ?? '').trim(),
      directory: String(settings.outputDirectory?.value ?? ''), signal: controller.signal
    })
    status(`PNG enregistré (${result.width} × ${result.height}) : ${result.path}`, false, clientId)
  } catch (error) {
    const message = controller.signal.aborted ? 'Capture interrompue ou délai dépassé ; les connexions ADB n’ont pas été modifiées.' :
      error instanceof Error ? error.message : 'La capture a échoué.'
    status(message, false, clientId)
    console.error(`Screenshot : ${message}`)
  } finally {
    clearTimeout(timeout)
    if (pending === controller) pending = undefined
  }
}

DeskThing.on(DESKTHING_EVENTS.START, async () => {
  await DeskThing.initSettings(defaults)
  settings = { ...defaults, ...await DeskThing.getSettings() }
  DeskThing.registerAction({ id: 'capture', name: 'Capturer l’écran DeskThing',
    description: 'Enregistrer le client visible en PNG sur le PC, après le délai configuré.',
    enabled: true, version: '0.1.2', icon: 'screenshot' })
  started = true
})
DeskThing.on(DESKTHING_EVENTS.SETTINGS, event => { settings = { ...settings, ...event.payload } })
DeskThing.on('capture', event => { void capture(event.clientId) })
DeskThing.on(DESKTHING_EVENTS.ACTION, event => {
  if (event.payload.id === 'capture') void capture(event.clientId)
})
DeskThing.on(DESKTHING_EVENTS.STOP, () => { started = false; pending?.abort() })
