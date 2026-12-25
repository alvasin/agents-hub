import { HubError } from './errors'
import { ProcessError, runProcess } from './run-process'

// How the user signs in to a remote. Git does not set these for hooks, so they are safe to keep.
const KEPT_GIT_VARIABLES = new Set([
  'GIT_ASKPASS',
  'GIT_CONFIG_GLOBAL',
  'GIT_PROXY_COMMAND',
  'GIT_SSH',
  'GIT_SSH_COMMAND',
  'GIT_SSH_VARIANT',
  'GIT_TERMINAL_PROMPT',
])
const KEPT_GIT_PREFIX = 'GIT_SSL_'

// Makes git and ssh fail instead of waiting for an answer nobody can give.
export function withoutGitPrompts(environment: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return {
    ...environment,
    GIT_TERMINAL_PROMPT: '0',
    SSH_ASKPASS_REQUIRE: 'force',
    SSH_ASKPASS: environment.SSH_ASKPASS ?? 'false',
  }
}

export interface GitOptions {
  // Added to the environment of this one call.
  env?: Record<string, string>
  // For commands that go online: whether git may ask for a password in the terminal.
  canPrompt?: boolean
}

// Errors other than a missing git stay ProcessError, so the caller can name what failed.
export async function runGit(
  args: string[],
  cwd?: string,
  options: GitOptions = {},
): Promise<string> {
  const ownEnvironment = { ...getIsolatedGitEnvironment(), ...options.env }
  const environment =
    options.canPrompt === false ? withoutGitPrompts(ownEnvironment) : ownEnvironment

  try {
    return await runProcess('git', args, cwd, environment, options.canPrompt === true)
  } catch (error) {
    if (error instanceof ProcessError && error.failure.isNotFound) {
      throw gitNotFound()
    }

    throw error
  }
}

// For commands that answer "no" with exit code 1: undefined then, and an error for any other code.
export async function runGitQuery(
  args: string[],
  cwd: string,
  options?: GitOptions,
): Promise<string | undefined> {
  try {
    return await runGit(args, cwd, options)
  } catch (error) {
    if (error instanceof ProcessError && error.failure.exitCode === 1) {
      return undefined
    }

    throw error
  }
}

// Git hooks export GIT_DIR, GIT_INDEX_FILE and the like. Sync runs from the hub's own hooks,
// so without this every command would act on the hub repository instead of its own folder.
export function getIsolatedGitEnvironment(): NodeJS.ProcessEnv {
  const environment: NodeJS.ProcessEnv = {}

  for (const [name, value] of Object.entries(process.env)) {
    const upperName = name.toUpperCase()
    const isKept = KEPT_GIT_VARIABLES.has(upperName) || upperName.startsWith(KEPT_GIT_PREFIX)
    if (isKept || !upperName.startsWith('GIT_')) {
      environment[name] = value
    }
  }

  return environment
}

function gitNotFound(): HubError {
  return new HubError(
    'GIT_NOT_FOUND',
    'git is not installed or not on PATH: install it and run the command again',
  )
}
