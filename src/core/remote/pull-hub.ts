import { HubError } from '../../platform/errors'
import { runGit } from '../../platform/git'
import { ProcessError } from '../../platform/run-process'
import { isAutosyncOn } from '../autosync/autosync-state'
import { loadHubConfig } from '../config/load-config'
import type { HubContext } from '../context'
import { withSyncLock } from '../state/sync-lock'
import { syncHub, type TargetOutcome } from '../sync/sync-hub'
import {
  assertGitIdentity,
  assertHubRepository,
  assertNoOperationInProgress,
  compareTrees,
  countCommits,
  type FileChange,
  fetchOrigin,
  findCommit,
  findCommonCommit,
  listTree,
  listUncommittedFiles,
  listUnmergedFiles,
  listUntrackedFiles,
  readBranch,
  readOriginUrl,
} from './hub-repository'
import {
  pullBlockedByLocalChanges,
  pullConflict,
  pullHistoryUnrelated,
  pullUnavailable,
} from './pull-errors'
import { gitFailed } from './remote-errors'

export interface PullOptions {
  dryRun?: boolean
  // Whether git may ask for a password in the terminal.
  canPrompt?: boolean
}

export interface PullPreview {
  url: string
  branch: string
  // False until the first push of this branch.
  isOnRemote: boolean
  incomingCommits: number
  // What the incoming commits change.
  files: FileChange[]
  // The hub has commits of its own, so the two histories are merged.
  needsMerge: boolean
  // Changed by commits on both sides: the merge may stop at them.
  changedOnBothSides: string[]
  // Uncommitted files the pull would overwrite.
  blockingFiles: string[]
}

export type PullOutcome =
  | { kind: 'nothing-to-pull' | 'planned'; preview: PullPreview }
  | { kind: 'pulled'; preview: PullPreview; commit: string }

export type SyncAfterPull =
  | { kind: 'synced'; targets: TargetOutcome[] }
  | { kind: 'turned-off' }
  | { kind: 'failed'; error: HubError }

// Either all the new commits are in the hub afterwards, or the hub is as it was before.
// Agents are not touched: see syncAfterPull.
export async function pullHub(
  context: HubContext,
  options: PullOptions = {},
): Promise<PullOutcome> {
  try {
    return await fetchAndMerge(context, options)
  } catch (error) {
    if (error instanceof ProcessError) {
      throw gitFailed(error.failure.message)
    }

    throw error
  }
}

// Takes the sync lock anew, so call it after pullHub has released it. A failure is returned:
// the files are already in the hub, and the user has to hear about both.
export async function syncAfterPull(context: HubContext, now: Date): Promise<SyncAfterPull> {
  try {
    const config = await loadHubConfig(context)
    if (!(await isAutosyncOn(config, context))) {
      return { kind: 'turned-off' }
    }

    return {
      kind: 'synced',
      targets: await syncHub(context, { dryRun: false, targetIds: [], now }),
    }
  } catch (error) {
    if (error instanceof HubError) {
      return { kind: 'failed', error }
    }

    throw error
  }
}

async function fetchAndMerge(context: HubContext, options: PullOptions): Promise<PullOutcome> {
  const { hubDir } = context
  const canPrompt = options.canPrompt === true

  await assertHubRepository(hubDir)
  const url = await readOriginUrl(hubDir)
  await fetchForPull(hubDir, url, canPrompt)

  // The post-merge hook of the hub starts a sync. It finds this lock taken and exits at once.
  return withSyncLock(context, () => mergeFetched(context, url, options))
}

async function fetchForPull(hubDir: string, url: string, canPrompt: boolean): Promise<void> {
  try {
    await fetchOrigin(hubDir, url, canPrompt)
  } catch (error) {
    if (error instanceof HubError && error.code === 'REMOTE_UNAVAILABLE') {
      throw pullUnavailable(String(error.details.reason))
    }

    throw error
  }
}

async function mergeFetched(
  context: HubContext,
  url: string,
  options: PullOptions,
): Promise<PullOutcome> {
  const { hubDir } = context

  await assertNoOperationInProgress(hubDir)
  const branch = await readBranch(hubDir)
  const remoteCommit = await findCommit(hubDir, `refs/remotes/origin/${branch}`)
  if (remoteCommit === undefined) {
    return { kind: 'nothing-to-pull', preview: createEmptyPreview(url, branch, false) }
  }

  const head = await findCommit(hubDir, 'HEAD')
  const baseCommit =
    head === undefined ? undefined : await findCommonCommit(hubDir, head, remoteCommit)
  if (head === undefined || baseCommit === undefined) {
    throw pullHistoryUnrelated()
  }
  if (baseCommit === remoteCommit) {
    return { kind: 'nothing-to-pull', preview: createEmptyPreview(url, branch, true) }
  }

  const preview = {
    ...createEmptyPreview(url, branch, true),
    ...(await compareSides(hubDir, { head, baseCommit, remoteCommit })),
  }
  if (options.dryRun === true) {
    return { kind: 'planned', preview }
  }
  if (preview.blockingFiles.length > 0) {
    throw pullBlockedByLocalChanges(preview.blockingFiles)
  }

  await mergeCommit(hubDir, preview, remoteCommit, options.canPrompt === true)
  const commit = await findCommit(hubDir, 'HEAD')
  if (commit === undefined || commit === head) {
    throw gitFailed('the new commits were not merged')
  }
  context.logger.child('pull').info(`received ${preview.incomingCommits} commits from ${url}`)

  return { kind: 'pulled', preview, commit }
}

function createEmptyPreview(url: string, branch: string, isOnRemote: boolean): PullPreview {
  return {
    url,
    branch,
    isOnRemote,
    incomingCommits: 0,
    files: [],
    needsMerge: false,
    changedOnBothSides: [],
    blockingFiles: [],
  }
}

async function compareSides(
  hubDir: string,
  commits: { head: string; baseCommit: string; remoteCommit: string },
) {
  const { head, baseCommit, remoteCommit } = commits
  const baseTree = await listTree(hubDir, baseCommit)
  const files = compareTrees(baseTree, await listTree(hubDir, remoteCommit))
  const ownFiles = compareTrees(baseTree, await listTree(hubDir, head))
  const incomingPaths = new Set(files.map((file) => file.path))
  const needsMerge = baseCommit !== head

  return {
    files,
    needsMerge,
    incomingCommits: await countCommits(hubDir, [remoteCommit, `^${head}`]),
    changedOnBothSides: ownFiles.map((file) => file.path).filter((path) => incomingPaths.has(path)),
    blockingFiles: await findBlockingFiles(hubDir, files, needsMerge),
  }
}

// Checked here although git has a check of its own: git overwrites ignored files, such as
// agents-hub.local.yaml, without a word.
async function findBlockingFiles(
  hubDir: string,
  incoming: FileChange[],
  needsMerge: boolean,
): Promise<string[]> {
  const uncommitted = await listUncommittedFiles(hubDir)
  const untracked = await listUntrackedFiles(hubDir)
  const writtenFiles = incoming.filter((file) => file.change !== 'deleted')

  // Cancelling a merge resets changed files, so there must be none before it starts.
  const blockingUncommitted = needsMerge ? uncommitted : findOverlapping(uncommitted, incoming)

  return [...blockingUncommitted, ...findOverlapping(untracked, writtenFiles)].sort()
}

// A file also overlaps with a folder of the same name: only one of them can stay.
function findOverlapping(localPaths: string[], incoming: FileChange[]): string[] {
  const files = new Set(incoming.map((file) => file.path))
  const folders = new Set(incoming.flatMap((file) => listParentFolders(file.path)))

  return localPaths.filter(
    (path) =>
      files.has(path) ||
      folders.has(path) ||
      listParentFolders(path).some((folder) => files.has(folder)),
  )
}

function listParentFolders(path: string): string[] {
  const names = path.split('/')

  return names.slice(1).map((_, index) => names.slice(0, index + 1).join('/'))
}

async function mergeCommit(
  hubDir: string,
  { branch, needsMerge }: PullPreview,
  remoteCommit: string,
  canPrompt: boolean,
): Promise<void> {
  if (needsMerge) {
    await assertGitIdentity(hubDir)
  }

  // Everything is explicit, because merge.* and branch.*.mergeOptions of the user change the
  // defaults. A conflict that rerere resolves from memory would not be listed.
  const args = [
    ...['-c', 'rerere.enabled=false', 'merge', '--quiet', '--no-stat'],
    ...['--commit', '--no-squash', '--no-autostash', needsMerge ? '--ff' : '--ff-only'],
    `--message=agents-hub: merge origin/${branch}`,
    remoteCommit,
  ]

  try {
    await runGit(args, hubDir, { canPrompt })
  } catch (error) {
    const conflicts = await listUnmergedFiles(hubDir)
    await cancelMerge(hubDir)
    if (conflicts.length > 0) {
      throw pullConflict(conflicts, branch)
    }

    throw error
  }
}

// Git may also refuse before the merge starts, and then there is nothing to cancel.
async function cancelMerge(hubDir: string): Promise<void> {
  const isMerging = (await findCommit(hubDir, 'MERGE_HEAD')) !== undefined
  if (isMerging) {
    await runGit(['merge', '--abort'], hubDir)
  }
}
