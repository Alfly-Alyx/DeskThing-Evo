import { isEvoSystemModule } from '@shared/constants/evoSystemModules'

// This capability stays in the main process. Renderer IPC cannot serialize it.
export const SYSTEM_MODULE_MAINTENANCE = Symbol('Evo system module maintenance')

export function assertSystemModuleAccess(appId: string, authorization?: symbol): void {
  // App IDs name a single directory. Reject path aliases before an installer
  // can resolve one onto the protected directory (including Windows aliases).
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(appId) || appId.endsWith('.')) {
    throw new Error('Identifiant d’application invalide : un nom de dossier simple est requis.')
  }
  if (isEvoSystemModule(appId.toLowerCase()) && authorization !== SYSTEM_MODULE_MAINTENANCE) {
    throw new Error(
      'Audio local Evo est un composant intégré de DeskThing. Sa maintenance est gérée par les mises à jour de DeskThing.'
    )
  }
}
