export const HIDDEN_LAUNCH_ARGUMENT = '--hidden'

/**
 * Auto-launch passes this argument so Windows startup can remain completely silent.
 * Keeping the detection in one place also prevents a second, background launch from
 * unexpectedly bringing an existing DeskThing Evo window to the foreground.
 */
export function isHiddenLaunch(commandLine: readonly string[] = process.argv): boolean {
  return commandLine.some((argument) => argument.toLowerCase() === HIDDEN_LAUNCH_ARGUMENT)
}
