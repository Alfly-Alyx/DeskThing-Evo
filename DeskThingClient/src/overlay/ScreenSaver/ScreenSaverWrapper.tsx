import React from 'react'
import { useUIStore } from '@src/stores/uiStore'

const ScreenSaverWrapper: React.FC = () => {
  const screensaverActive = useUIStore((state) => state.isScreensaverActive)
  const setScreensaverActive = useUIStore((state) => state.setScreensaverActive)

  if (!screensaverActive) return null

  return (
    <div
      className="fixed inset-0 z-[1000] h-screen w-screen bg-black"
      aria-label="Écran en veille"
      onPointerDown={(event) => {
        // Touching the screen wakes it without activating what is underneath.
        event.preventDefault()
        event.stopPropagation()
        setScreensaverActive(false)
      }}
    />
  )
}

export default ScreenSaverWrapper
