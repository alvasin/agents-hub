import { HubError } from './errors'
import { ProcessError, runProcess } from './run-process'

// How the user signs in to a remote. Git does not set these for hooks, so they are safe to keep.
const KEPT_GIT_VARIABLES = new Set([
  'GIT_ASKPASS',
  'GIT_SSH',
  'GIT_SSH_COMMAND',
  'GIT_SSH_VARIANT',
  'GIT_TERMINAL_PROMPT',
])

// Errors other than a missing git stay ProcessError, so the caller can name what failed.
export async function runGit(args: string[], cwd?: string): Promise<string> {
  try {
    return await runProcess('git', args, cwd, getIsolatedGitEnvironment())
  } catch (error) {
    if (error instanceof ProcessError && error.failure.isNotFound) {
      throw gitNotFound()
    }

    throw error
  }
}

// Git hooks export GIT_DIR, GIT_INDEX_FILE and the like. Sync runs from the hub's own hooks,
// so without this every command would act on the hub repository instead of its own folder.
function getIsolatedGitEnvironment(): NodeJS.ProcessEnv {
  const environment: NodeJS.ProcessEnv = {}

  for (const [name, value] of Object.entries(process.env)) {
    const upperName = name.toUpperCase()
    const isRemoved = upperName.startsWith('GIT_') && !KEPT_GIT_VARIABLES.has(upperName)
    if (!isRemoved) {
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
