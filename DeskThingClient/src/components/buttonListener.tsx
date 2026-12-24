import { useMappingStore } from '@src/stores'
import { useUIStore } from '@src/stores/uiStore'
import { useEffect } from 'react'
import { EventMode } from '@deskthing/types'

const DOUBLE_PRESS_DELAY = 350

/**
 * The `ButtonListener` component is responsible for handling keyboard and mouse wheel events and executing corresponding actions.
 *
 * It sets up event listeners for `keydown`, `keyup`, and `wheel` events, and uses the `useMappingStore` to retrieve and execute the appropriate actions based on the event type and key/scroll direction.
 *
 * The component also manages the state of button presses, including handling long presses and differentiating between short and long presses.
 */
export const ButtonListener = () => {
  const executeAction = useMappingStore((store) => store.executeAction)
  const executeKey = useMappingStore((store) => store.executeKey)
  const getActions = useMappingStore((store) => store.getButtonAction)
  const setScreensaverActive = useUIStore((store) => store.setScreensaverActive)

  useEffect(() => {
    const longPressTimeouts = new Map<string, number>()
    const buttonStates: { [key: string]: EventMode } = {}
    const wakeOnlyKeyUps = new Set<string>()
    let pendingAppsButtonPress: number | undefined

    const clearLongPressTimeout = (key: string) => {
      const timeout = longPressTimeouts.get(key)
      if (timeout !== undefined) {
        clearTimeout(timeout)
        longPressTimeouts.delete(key)
      }
    }

    const keyDownHandler = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return

      // The first physical input only wakes the display. Its corresponding
      // key-up is swallowed as well so waking can never launch an app/action.
      if (useUIStore.getState().isScreensaverActive) {
        setScreensaverActive(false)
        wakeOnlyKeyUps.add(e.key)
        e.preventDefault()
        e.stopImmediatePropagation()
        return
      }

      // Only set down if it is not already down or already a long press
      if (
        buttonStates[e.key] !== EventMode.PressLong &&
        buttonStates[e.key] !== EventMode.KeyDown
      ) {
        const action = getActions(e.code, EventMode.KeyDown)
        if (action) executeAction(action)
        buttonStates[e.key] = EventMode.KeyDown
      }

      // Ensure that you dont double-call a long press
      if (!longPressTimeouts.has(e.key)) {
        const timeout = window.setTimeout(() => {
          buttonStates[e.key] = EventMode.PressLong
          const longPressAction = getActions(e.code, EventMode.PressLong)
          if (longPressAction) executeAction(longPressAction)
        }, 400)

        longPressTimeouts.set(e.key, timeout)
      }
    }
    const keyUpHandler = (e: KeyboardEvent) => {
      if (wakeOnlyKeyUps.has(e.key)) {
        wakeOnlyKeyUps.delete(e.key)
        buttonStates[e.key] = EventMode.KeyUp
        clearLongPressTimeout(e.key)
        e.preventDefault()
        e.stopImmediatePropagation()
        return
      }

      if (e.defaultPrevented) return

      // Dont notify if the most recent action was a longpress
      if (buttonStates[e.key] !== EventMode.PressLong) {
        const shortPressAction = getActions(e.code, EventMode.PressShort)

        if (e.code === 'Escape') {
          if (pendingAppsButtonPress !== undefined) {
            clearTimeout(pendingAppsButtonPress)
            pendingAppsButtonPress = undefined
            setScreensaverActive(true)
          } else {
            // A single press still toggles the app tray. Delaying it briefly
            // lets a second press turn the screen off without flashing the tray.
            pendingAppsButtonPress = window.setTimeout(() => {
              pendingAppsButtonPress = undefined
              shortPressAction && executeAction(shortPressAction)
            }, DOUBLE_PRESS_DELAY)
          }
        } else {
          shortPressAction && executeAction(shortPressAction)
        }
      }

      const action = getActions(e.code, EventMode.KeyUp)
      action && executeAction(action)
      buttonStates[e.key] = EventMode.KeyUp

      // Clear the event timeout to cancel a long press and cleanup
      clearLongPressTimeout(e.key)
    }

    window.addEventListener('keydown', keyDownHandler)
    window.addEventListener('keyup', keyUpHandler)

    return () => {
      window.removeEventListener('keydown', keyDownHandler)
      window.removeEventListener('keyup', keyUpHandler)
      longPressTimeouts.forEach((timeout) => clearTimeout(timeout))
      if (pendingAppsButtonPress !== undefined) clearTimeout(pendingAppsButtonPress)
    }
  }, [executeAction, getActions, setScreensaverActive])

  useEffect(() => {
    const handleScroll = (event: WheelEvent) => {
      if (event.defaultPrevented) return

      if (useUIStore.getState().isScreensaverActive) {
        setScreensaverActive(false)
        event.stopImmediatePropagation()
        return
      }

      const dominantDelta =
        Math.abs(event.deltaY) >= Math.abs(event.deltaX) ? event.deltaY : event.deltaX

      if (dominantDelta === 0) return

      // The Car Thing rotary encoder can alternate between the horizontal and
      // vertical wheel axes. Treat both axes with the same sign convention so
      // one physical direction can never alternate between volume up and down.
      executeKey('Scroll', dominantDelta > 0 ? EventMode.ScrollUp : EventMode.ScrollDown)
    }

    window.addEventListener('wheel', handleScroll, { passive: true })

    return () => {
      window.removeEventListener('wheel', handleScroll)
    }
  }, [executeKey, setScreensaverActive])

  return null
}
