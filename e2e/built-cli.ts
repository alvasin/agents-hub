import { type ChildProcess, spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'

const CLI_FILE = resolve(import.meta.dirname, '..', 'dist', 'main.js')

// A process needs these to start; everything else stays out, so that CODEX_HOME,
// AGENTS_HUB_DIR and the like never lead a test to the developer's real agents.
const PASSED_VARIABLES = ['PATH', 'SystemRoot', 'TEMP', 'TMP']

export interface CliResult {
  exitCode: number | null
  stdout: string
  stderr: string
}

export interface StartedCli {
  process: ChildProcess
  // Everything printed so far, both streams.
  readOutput(): string
}

// For a command that keeps running: the test stops it itself.
export function startBuiltCli(homeDir: string, args: string[]): StartedCli {
  const child = spawn(process.execPath, [CLI_FILE, ...args], {
    cwd: homeDir,
    env: createEnvironment(homeDir),
  })
  let output = ''
  for (const stream of [child.stdout, child.stderr]) {
    stream.setEncoding('utf8').on('data', (text) => {
      output += text
    })
  }

  return { process: child, readOutput: () => output }
}

export function runBuiltCli(
  homeDir: string,
  args: string[],
  environment: NodeJS.ProcessEnv = {},
): CliResult {
  if (!existsSync(CLI_FILE)) {
    throw new Error(`${CLI_FILE} is missing: run "pnpm build" first`)
  }

  const result = spawnSync(process.execPath, [CLI_FILE, ...args], {
    cwd: homeDir,
    env: { ...createEnvironment(homeDir), ...environment },
    encoding: 'utf8',
  })
  if (result.error !== undefined) {
    throw result.error
  }

  return { exitCode: result.status, stdout: result.stdout, stderr: result.stderr }
}

// For a test that has to answer the command itself, for example as a git server.
export async function runBuiltCliAsync(homeDir: string, args: string[]): Promise<CliResult> {
  const child = spawn(process.execPath, [CLI_FILE, ...args], {
    cwd: homeDir,
    env: createEnvironment(homeDir),
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const result: CliResult = { exitCode: null, stdout: '', stderr: '' }
  child.stdout.setEncoding('utf8').on('data', (text) => {
    result.stdout += text
  })
  child.stderr.setEncoding('utf8').on('data', (text) => {
    result.stderr += text
  })
  const [exitCode] = await once(child, 'close')

  return { ...result, exitCode }
}

function createEnvironment(homeDir: string): NodeJS.ProcessEnv {
  const environment: NodeJS.ProcessEnv = {
    HOME: homeDir,
    USERPROFILE: homeDir,
    APPDATA: join(homeDir, 'AppData', 'Roaming'),
    LOCALAPPDATA: join(homeDir, 'AppData', 'Local'),
    XDG_CONFIG_HOME: join(homeDir, '.config'),
  }
  for (const name of PASSED_VARIABLES) {
    environment[name] = process.env[name]
  }

  return environment
}
