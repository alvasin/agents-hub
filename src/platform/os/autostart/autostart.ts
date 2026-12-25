export interface AutostartCommand {
  program: string
  args: string[]
}

// Keeps one program running for the current user: starts it at every login and again after a crash.
export interface Autostart {
  // Also starts the program right away. Safe to repeat: the new command replaces the old one.
  install(command: AutostartCommand): Promise<void>
  // Does not stop a program that is already running. Safe to repeat.
  remove(): Promise<void>
  isInstalled(): Promise<boolean>
}
