import { homedir } from 'node:os'

// Everything a command takes from the process, passed in so commands run the same in tests.
export interface CliIo {
  cwd: string
  homeDir: string
  env: Record<string, string | undefined>
  stdout(text: string): void
  stderr(text: string): void
  now(): Date
}

export function createProcessIo(): CliIo {
  return {
    cwd: process.cwd(),
    homeDir: homedir(),
    env: process.env,
    stdout: (text) => process.stdout.write(`${text}\n`),
    stderr: (text) => process.stderr.write(`${text}\n`),
    now: () => new Date(),
  }
}
