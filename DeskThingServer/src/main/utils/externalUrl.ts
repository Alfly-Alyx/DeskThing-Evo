/**
 * Links that reach the system browser come from apps, their tasks and
 * release data. Only web and mail links may leave the program: any other
 * scheme (file:, a share, a protocol handler of another program) could
 * open or run something on the PC.
 */
export const isOpenableExternalUrl = (value: unknown): value is string => {
  if (typeof value !== 'string') return false
  try {
    const { protocol } = new URL(value)
    return protocol === 'https:' || protocol === 'http:' || protocol === 'mailto:'
  } catch {
    return false
  }
}
