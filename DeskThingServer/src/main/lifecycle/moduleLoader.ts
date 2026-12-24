/**
 * Handles loading and initialization of application modules
 */
import { updateLoadingStatus } from '../windows/loadingWindow'
import '@server/system/process' // handles process errors 
/**
 * Loads and initializes all required modules
 */
export async function loadModules(): Promise<void> {
  try {
    // The device connection must not depend on the desktop renderer (which does
    // not exist during a silent launch) or on slower, non-essential stores.
    // Starting the platforms first also lets an already-connected DeskThing
    // reconnect immediately after Windows or DeskThing Evo starts.
    updateLoadingStatus('Initializing platforms...')
    const { initializePlatforms } = await import('../stores/platforms/platformInitializer')
    await initializePlatforms()

    updateLoadingStatus('Initializing stores...')
    const { initializeStores } = await import('../services/utility/storeInitializer')
    await initializeStores()
    return
  } catch (error) {
    console.error('Error loading modules: ', error)
    return
  }
}
