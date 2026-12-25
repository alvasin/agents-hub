export interface AutostartCommand {
  program: string
  args: string[]
  // Variables of the terminal that the program needs. Windows gives a task the saved variables of
  // the user itself, so there it is ignored.
  env?: Record<string, string>
}

// Keeps one program running for the current user: starts it at every login and again after a crash.
export interface Autostart {
  // Also starts the program right away. Safe to repeat: the new command replaces the old one.
  install(command: AutostartCommand): Promise<void>
  // A program that is already running may be stopped or left to end by itself. Safe to repeat.
  remove(): Promise<void>
  isInstalled(): Promise<boolean>
}
