import { useEffect } from 'react'
import { useUIStore } from '@src/stores/uiStore'
import { useWebSocketStore } from '@src/stores/websocketStore'

export const CONNECTION_SLEEP_DELAY_MS = 60_000

/**
 * Blanks the display after one minute without a server connection while the
 * WebSocket manager keeps reconnecting in the background. A successful
 * connection wakes the display immediately. Manual sleep remains independent
 * while the device is connected.
 */
export const ConnectionSleepManager = () => {
  const isConnected = useWebSocketStore((state) => state.isConnected)

  useEffect(() => {
    if (isConnected) {
      useUIStore.getState().setScreensaverActive(false)
      return
    }

    let sleepTimer: number | undefined

    const clearSleepTimer = () => {
      if (sleepTimer !== undefined) {
        window.clearTimeout(sleepTimer)
        sleepTimer = undefined
      }
    }

    const scheduleSleep = () => {
      clearSleepTimer()
      if (useUIStore.getState().isScreensaverActive) return

      sleepTimer = window.setTimeout(() => {
        sleepTimer = undefined
        if (!useWebSocketStore.getState().isConnected) {
          useUIStore.getState().setScreensaverActive(true)
        }
      }, CONNECTION_SLEEP_DELAY_MS)
    }

    scheduleSleep()
    const unsubscribe = useUIStore.subscribe((state, previousState) => {
      if (state.isScreensaverActive) {
        clearSleepTimer()
      } else if (previousState.isScreensaverActive) {
        // An input woke the screen while the host is still absent. Give the
        // user another full minute before blanking it again.
        scheduleSleep()
      }
    })

    return () => {
      unsubscribe()
      clearSleepTimer()
    }
  }, [isConnected])

  return null
}
