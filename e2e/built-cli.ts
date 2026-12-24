import { spawnSync } from 'node:child_process'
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

export function runBuiltCli(homeDir: string, args: string[]): CliResult {
  if (!existsSync(CLI_FILE)) {
    throw new Error(`${CLI_FILE} is missing: run "pnpm build" first`)
  }

  const result = spawnSync(process.execPath, [CLI_FILE, ...args], {
    cwd: homeDir,
    env: createEnvironment(homeDir),
    encoding: 'utf8',
  })
  if (result.error !== undefined) {
    throw result.error
  }

  return { exitCode: result.status, stdout: result.stdout, stderr: result.stderr }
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
