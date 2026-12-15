import { mkdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { inspectPath } from '../../platform/links/inspect'
import { ProcessError, runProcess } from '../../platform/run-process'
import { gitNotFound } from './source-errors'

// Errors other than a missing git stay ProcessError, so the caller can name the source.
async function git(args: string[], cwd?: string): Promise<string> {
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
// so without this every command would act on the hub repository instead of the cache.
export function getIsolatedGitEnvironment(): NodeJS.ProcessEnv {
  const environment: NodeJS.ProcessEnv = {}

  for (const [name, value] of Object.entries(process.env)) {
    if (!name.toUpperCase().startsWith('GIT_')) {
      environment[name] = value
    }
  }

  return environment
}

// The commit a branch or tag points to now. Without a ref, the default branch.
export async function resolveRef(url: string, ref: string | undefined): Promise<string> {
  const output = await git(['ls-remote', url, ref ?? 'HEAD'])
  const commit = output.split(/\s/)[0]
  if (commit === undefined || commit === '') {
    throw new ProcessError({ isNotFound: false, message: `ref "${ref ?? 'HEAD'}" not found` })
  }

  return commit
}

// Downloads exactly one commit without history: small, fast, and the same on every machine.
export async function checkoutCommit(dir: string, url: string, commit: string): Promise<void> {
  await rm(dir, { recursive: true, force: true })
  await mkdir(dir, { recursive: true })

  await git(['init', '--quiet'], dir)
  await git(['fetch', '--quiet', '--depth', '1', url, commit], dir)
  await git(['-c', 'advice.detachedHead=false', 'checkout', '--quiet', 'FETCH_HEAD'], dir)
}

// Undefined when the folder is missing or is not a downloaded source.
export async function getCheckedOutCommit(dir: string): Promise<string | undefined> {
  // A missing cwd would look like a missing git, so the folder is checked first.
  const state = await inspectPath(join(dir, '.git'))
  if (state.kind !== 'directory') {
    return undefined
  }

  const output = await git(['rev-parse', 'HEAD'], dir).catch((error: unknown) => {
    if (error instanceof ProcessError) {
      return undefined
    }

    throw error
  })

  return output?.trim()
}

export function getCacheDir(hubDir: string, sourceId: string): string {
  return join(hubDir, '.hub', 'sources', sourceId.replaceAll(/[\\/:]/g, '__'))
}
