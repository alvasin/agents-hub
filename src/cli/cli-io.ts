import { homedir } from 'node:os'
import { type Prompts, prompts } from './prompts'
import { createTheme, type Theme } from './theme'

// Everything a command takes from the process, passed in so commands run the same in tests.
export interface CliIo {
  cwd: string
  homeDir: string
  env: Record<string, string | undefined>
  stdout(text: string): void
  stderr(text: string): void
  now(): Date
  prompts: Prompts
  isInteractive: boolean
  theme: Theme
}

export function createProcessIo(): CliIo {
  return {
    cwd: process.cwd(),
    homeDir: homedir(),
    env: process.env,
    stdout: (text) => process.stdout.write(`${text}\n`),
    stderr: (text) => process.stderr.write(`${text}\n`),
    now: () => new Date(),
    prompts,
    isInteractive:
      process.stdin.isTTY === true && process.stdout.isTTY === true && process.env.CI === undefined,
    theme: createTheme(shouldUseColor(process.stdout, process.env)),
  }
}

// Same order as Node's own check: FORCE_COLOR wins, then a color terminal.
// hasColors() also respects NO_COLOR and TERM=dumb; it exists only on terminal streams.
function shouldUseColor(stream: NodeJS.WriteStream, env: NodeJS.ProcessEnv): boolean {
  if (env.FORCE_COLOR !== undefined) {
    return env.FORCE_COLOR !== '0'
  }

  return stream.isTTY === true && stream.hasColors()
}
