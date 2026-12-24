import { createDeskThing } from '@deskthing/client'
import type { ToScreenshot, FromScreenshot } from '../shared/transit'
import './style.css'

const DeskThing = createDeskThing<FromScreenshot, ToScreenshot>()
const button = document.querySelector<HTMLButtonElement>('#capture')!
const status = document.querySelector<HTMLElement>('#status')!
let timer: ReturnType<typeof setTimeout> | undefined
button.addEventListener('click', () => {
  button.disabled = true
  status.textContent = 'Demande de capture…'
  DeskThing.send({ type: 'capture', request: 'take' })
  clearTimeout(timer)
  timer = setTimeout(() => {
    button.disabled = false
    status.textContent = 'Aucune confirmation reçue. Vérifiez les journaux de Screenshot sur le PC avant de réessayer.'
  }, 65000)
})
DeskThing.on('capture_status', event => {
  status.textContent = event.payload.message
  button.disabled = event.payload.busy
  if (!event.payload.busy) clearTimeout(timer)
})
window.addEventListener('pagehide', () => clearTimeout(timer))
