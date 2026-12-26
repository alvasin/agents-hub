import { mkdir, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { runGit } from '../../platform/git'
import { ignoreMissing } from '../../platform/ignore-missing'
import { inspectPath } from '../../platform/links/inspect'
import { ProcessError } from '../../platform/run-process'

// The commit a branch or tag points to now. Without a ref, the default branch.
export async function resolveRef(url: string, ref: string | undefined): Promise<string> {
  const output = await runGit(['ls-remote', url, ref ?? 'HEAD'])
  const commit = output.split(/\s/)[0]
  if (commit === undefined || commit === '') {
    throw new ProcessError({ isNotFound: false, message: `ref "${ref ?? 'HEAD'}" not found` })
  }

  return commit
}

// Downloads exactly one commit without history: small, fast, and the same on every machine.
// It lands next to the current copy, which stays usable until replaceCopy. Returns its folder.
export async function downloadCommit(dir: string, url: string, commit: string): Promise<string> {
  const nextDir = `${dir}.next`
  await rm(nextDir, { recursive: true, force: true })
  await mkdir(nextDir, { recursive: true })

  try {
    await runGit(['init', '--quiet'], nextDir)
    await runGit(['fetch', '--quiet', '--depth', '1', url, commit], nextDir)
    await runGit(['-c', 'advice.detachedHead=false', 'checkout', '--quiet', 'FETCH_HEAD'], nextDir)
  } catch (error) {
    await rm(nextDir, { recursive: true, force: true })
    throw error
  }

  return nextDir
}

// A folder in use cannot be renamed on Windows. Then the current copy stays whole, while
// removing it first could leave half of it.
export async function replaceCopy(dir: string, nextDir: string): Promise<void> {
  const oldDir = `${dir}.old`
  await rm(oldDir, { recursive: true, force: true })
  await rename(dir, oldDir).catch(ignoreMissing)

  try {
    await rename(nextDir, dir)
  } catch (error) {
    await rename(oldDir, dir).catch(ignoreMissing)
    throw error
  }

  await rm(oldDir, { recursive: true, force: true })
}

// Undefined when the folder is missing or is not a downloaded source.
export async function getCheckedOutCommit(dir: string): Promise<string | undefined> {
  // A missing cwd would look like a missing git, so the folder is checked first.
  const state = await inspectPath(join(dir, '.git'))
  if (state.kind !== 'directory') {
    return undefined
  }

  const output = await runGit(['rev-parse', 'HEAD'], dir).catch((error: unknown) => {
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
