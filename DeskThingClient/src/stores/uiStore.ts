
import { create } from 'zustand'

interface UIState {
  isScreensaverActive: boolean
  setScreensaverActive: (active: boolean) => void
}

/**
 * The `useUIStore` is a Zustand store that manages the UI state of the application.
 * 
 * The store provides the following functionality:
 * - `isScreensaverActive`: Tracks if the screensaver is currently active
 * - `setScreensaverActive`: Sets the screensaver active state
 */
export const useUIStore = create<UIState>((set) => ({
  isScreensaverActive: false,

  setScreensaverActive: (active) => set({ isScreensaverActive: active }),
}))
