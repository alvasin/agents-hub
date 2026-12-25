import { readdir, rm, rmdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { HubError } from '../../../platform/errors'
import { runGit } from '../../../platform/git'
import { ignoreMissing } from '../../../platform/ignore-missing'
import { inspectPath } from '../../../platform/links/inspect'
import { createLogger } from '../../../platform/log/logger'
import { ProcessError } from '../../../platform/run-process'
import { loadHubConfig, SHARED_CONFIG_FILE } from '../../config/load-config'
import type { HubContext } from '../../context'
import { findHubDir } from '../../hub-location'
import { hasHubConfig } from '../../init/init-hub'
import { assertOutsideRepository, findCommit, listRemoteBranches } from '../hub-repository'
import { remoteUrlHasPassword } from '../remote-errors'
import { hasPassword } from '../remote-visibility'
import {
  cloneConfigUnusable,
  cloneDirNotEmpty,
  cloneFailed,
  cloneNotAHub,
  hubAlreadyConnected,
} from './clone-errors'

export interface CloneOptions {
  // A relative address is resolved from here.
  cwd: string
  canPrompt?: boolean
}

// Git would convert line endings before init adds .gitattributes to a hub that has none.
const KEEP_LINE_ENDINGS = ['-c', 'core.autocrlf=false']

// Gets a hub made on another computer into context.hubDir. After an error the disk is as before.
// Nothing here may log before the clone: the log file is inside the hub folder.
export async function cloneHub(
  context: HubContext,
  url: string,
  options: CloneOptions,
): Promise<void> {
  const { hubDir } = context
  if (hasPassword(url)) {
    throw remoteUrlHasPassword()
  }

  await assertNoConnectedHub(context, options.cwd)
  await assertEmptyFolder(hubDir)
  const missingDirs = await listMissingDirs(hubDir)
  await assertOutsideRepository(hubDir, dirname(missingDirs.at(-1) ?? hubDir))

  try {
    await runClone(hubDir, url, options)
    await assertUsableHub(context, url)
  } catch (error) {
    await removeClone(hubDir, missingDirs)
    throw error instanceof ProcessError ? cloneFailed(error.failure.message) : error
  }
}

// Eject keeps the saved path but leaves no targets, so a hub without them may be replaced.
async function assertNoConnectedHub(context: HubContext, cwd: string): Promise<void> {
  const { environment, os } = context
  const knownHubDir = await findHubDir({ cwd, environment, os }).catch(ignoreHubNotFound)
  if (knownHubDir === undefined || !(await hasHubConfig(knownHubDir))) {
    return
  }

  const logger = createLogger({ scope: 'remote', sinks: [] })
  const { targets } = await loadHubConfig({ ...context, hubDir: knownHubDir, logger })
  if (targets.length > 0) {
    throw hubAlreadyConnected(knownHubDir)
  }
}

function ignoreHubNotFound(error: unknown): undefined {
  if (error instanceof HubError && error.code === 'HUB_NOT_FOUND') {
    return undefined
  }

  throw error
}

async function assertEmptyFolder(dir: string): Promise<void> {
  const state = await inspectPath(dir)
  if (state.kind === 'missing') {
    return
  }

  const isFolder = state.kind === 'directory' || (state.kind === 'link' && !state.isBroken)
  if (!isFolder || (await readdir(dir)).length > 0) {
    throw cloneDirNotEmpty(dir)
  }
}

// The folder and its parents that git will create, the deepest first.
async function listMissingDirs(dir: string): Promise<string[]> {
  const missingDirs: string[] = []
  let current = dir

  while ((await inspectPath(current)).kind === 'missing' && dirname(current) !== current) {
    missingDirs.push(current)
    current = dirname(current)
  }

  return missingDirs
}

async function runClone(hubDir: string, url: string, options: CloneOptions): Promise<void> {
  const canPrompt = options.canPrompt === true
  const args = ['clone', '--quiet', '--origin', 'origin', '--', url, hubDir]
  await runGit([...KEEP_LINE_ENDINGS, ...args], options.cwd, { canPrompt })

  if ((await findCommit(hubDir, 'HEAD')) === undefined) {
    await checkOutOnlyBranch(hubDir, url)
  }
}

// The default branch of a server may not exist: "master" there, while the hub was pushed to "main".
async function checkOutOnlyBranch(hubDir: string, url: string): Promise<void> {
  const [branch, ...otherBranches] = await listRemoteBranches(hubDir)
  if (branch === undefined) {
    throw cloneNotAHub(
      url,
      'the repository is empty. Run "agents-hub push" on the computer that has the hub',
    )
  }
  if (otherBranches.length > 0) {
    const names = [branch, ...otherBranches].join(', ')
    throw cloneNotAHub(
      url,
      `its default branch does not exist. Set it on the server to one of: ${names}`,
    )
  }

  const args = ['checkout', '--quiet', '-b', branch, '--track', `origin/${branch}`]
  await runGit([...KEEP_LINE_ENDINGS, ...args], hubDir)
}

async function assertUsableHub(context: HubContext, url: string): Promise<void> {
  if (!(await hasHubConfig(context.hubDir))) {
    throw cloneNotAHub(url, `it has no ${SHARED_CONFIG_FILE}`)
  }

  try {
    await loadHubConfig(context)
  } catch (error) {
    throw error instanceof HubError ? cloneConfigUnusable(error) : error
  }
}

// Folders that were there before stay, and so does a parent that got other files meanwhile.
async function removeClone(hubDir: string, createdDirs: string[]): Promise<void> {
  const entries = (await readdir(hubDir).catch(ignoreMissing)) ?? []
  for (const entry of entries) {
    const path = join(hubDir, entry)
    await rm(path, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  }

  for (const dir of createdDirs) {
    await rmdir(dir).catch(() => undefined)
  }
}
