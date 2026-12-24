import { App, TagTypes } from '@deskthing/types'
import { isSourceOnlyModule } from '@shared/constants/evoSystemModules'

/**
 * Audio sources without a web interface are background services. Sending them
 * to the client makes the first physical app button open a blank utility page.
 */
export const isClientVisibleApp = (app: App): boolean => {
  const tags = app.manifest?.tags ?? []

  if (tags.includes(TagTypes.UTILITY_ONLY)) return false
  if (isSourceOnlyModule(app)) return false

  return true
}
