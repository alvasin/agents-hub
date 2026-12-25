import { copyFile, rm, utimes } from 'node:fs/promises'
import { join } from 'node:path'
import { HubError } from '../../platform/errors'
import { runGit, runGitQuery } from '../../platform/git'
import { ignoreMissing } from '../../platform/ignore-missing'
import { ProcessError } from '../../platform/run-process'
import { type HubConfig, loadHubConfig } from '../config/load-config'
import type { HubContext } from '../context'
import { addIgnoredEntries, findMissingIgnoredEntries } from '../init/init-hub'
import { withSyncLock } from '../state/sync-lock'
import {
  checkContent,
  checkNestedClones,
  findAbsolutePaths,
  findMachineFiles,
  findNestedClones,
  findUnignoredEntries,
  getFindingKey,
  type HubProblem,
  type PushWarning,
  type SecretFinding,
} from './check-push'
import { describeChanges } from './commit-message'
import { findSecrets, hideSecrets } from './find-secrets'
import {
  assertGitIdentity,
  assertHubRepository,
  assertNoOperationInProgress,
  asUnavailable,
  compareTrees,
  countCommits,
  countUnpushedCommits,
  type FileChange,
  fetchOrigin,
  findCommit,
  findCommonCommit,
  findUnrelatedBranch,
  listTree,
  NESTED_REPOSITORY_MODE,
  readBranch,
  readOriginUrl,
} from './hub-repository'
import {
  gitFailed,
  pushBlocked,
  pushNotConfirmed,
  remoteHasChanges,
  remoteHistoryUnrelated,
} from './remote-errors'
import {
  checkVisibility,
  getRepositoryName,
  type RemoteRecord,
  readRemoteRecord,
  type Visibility,
  type VisibilityProbe,
  writeRemoteRecord,
} from './remote-visibility'

const PUSH_INDEX_FILE = join('.hub', 'push-index')

// What the user agreed to. The flags cover what they name; the snapshot covers everything that
// was shown, and stops counting as soon as any of it changes.
export interface PushApproval {
  allowPublic?: boolean
  allowUnverified?: boolean
  // Paths relative to the hub, as shown in the findings.
  allowedPaths?: string[]
  snapshot?: string
}

export interface PushOptions {
  message?: string
  dryRun?: boolean
  approval?: PushApproval
  // Whether git may ask for a password in the terminal.
  canPrompt?: boolean
  probe?: VisibilityProbe
}

export interface PushPreview {
  url: string
  repositoryName: string
  branch: string
  visibility: Visibility
  wasPrivate: boolean
  // What changes on the server, uncommitted files included.
  files: FileChange[]
  hasUncommittedChanges: boolean
  unpushedCommits: number
  incomingCommits: number
  secrets: SecretFinding[]
  problems: HubProblem[]
  warnings: PushWarning[]
  // What still needs the user's answer.
  needsVisibilityConsent: boolean
  unconfirmedSecrets: SecretFinding[]
  snapshot: string
}

export type PushOutcome =
  | { kind: 'nothing-to-push' | 'planned' | 'needs-approval'; preview: PushPreview }
  | { kind: 'pushed'; preview: PushPreview; commit: string; pushedCommits: number }

interface HubState {
  head: string | undefined
  // The hub's files as a commit would store them.
  tree: string
  changes: FileChange[]
}

type PreparedPush =
  | { kind: 'stopped'; outcome: PushOutcome }
  | { kind: 'ready'; preview: PushPreview; commit: string }

// Never asks: what needs an answer comes back as "needs-approval", and the caller runs it again
// with the approval. Everything is checked anew each time.
export async function pushHub(
  context: HubContext,
  options: PushOptions = {},
): Promise<PushOutcome> {
  try {
    return await checkAndPush(context, options)
  } catch (error) {
    if (error instanceof ProcessError) {
      throw gitFailed(error.failure.message)
    }

    throw error
  }
}

async function checkAndPush(context: HubContext, options: PushOptions): Promise<PushOutcome> {
  const { hubDir } = context
  const canPrompt = options.canPrompt === true

  await assertHubRepository(hubDir)
  assertMessageHasNoSecrets(options.message)
  const url = await readOriginUrl(hubDir)
  await fetchOrigin(hubDir, url, canPrompt)
  const record = await readRemoteRecord(hubDir, url)
  const visibility = await checkVisibility(url, record, options.probe)

  const prepared = await withSyncLock(context, () =>
    preparePush(context, options, { url, visibility, record }),
  )
  if (prepared.kind === 'stopped') {
    return prepared.outcome
  }

  const { commit, preview } = prepared
  const pushedCommits = await countUnpushedCommits(hubDir, commit)
  await sendCommit(hubDir, preview, commit, canPrompt)
  context.logger.child('push').info(`sent ${pushedCommits} commits to ${url}`)

  return { kind: 'pushed', preview, commit, pushedCommits }
}

async function preparePush(
  context: HubContext,
  options: PushOptions,
  remote: { url: string; visibility: Visibility; record: RemoteRecord | undefined },
): Promise<PreparedPush> {
  const { hubDir } = context
  const { url, visibility } = remote
  const approval = options.approval ?? {}

  await assertNoOperationInProgress(hubDir)
  const { preview, state } = await buildPreview(context, options, remote)

  const hasSomethingToSend = preview.hasUncommittedChanges || preview.unpushedCommits > 0
  if (!hasSomethingToSend) {
    return { kind: 'stopped', outcome: { kind: 'nothing-to-push', preview } }
  }
  if (options.dryRun === true) {
    return { kind: 'stopped', outcome: { kind: 'planned', preview } }
  }

  assertNotBlocked(preview.problems, preview.secrets, visibility)
  if (preview.needsVisibilityConsent || preview.unconfirmedSecrets.length > 0) {
    return { kind: 'stopped', outcome: { kind: 'needs-approval', preview } }
  }

  const isAccepted = visibility === 'public' || visibility === 'unverified'
  await writeRemoteRecord(hubDir, { url, visibility, isAccepted })

  if (preview.hasUncommittedChanges) {
    await commitTree(hubDir, state, options)
  }
  const commit = await findCommit(hubDir, 'HEAD')
  if (commit === undefined) {
    throw gitFailed('the commit was not created')
  }

  // The user's own git hooks may have changed the commit, so what is sent is checked once more.
  const sent = await checkContent(hubDir, [], commit)
  assertNotBlocked(sent.problems, sent.secrets, visibility)
  const shownKeys = new Set(preview.secrets.map(getFindingKey))
  const newSecrets = findUnconfirmed(sent.secrets, approval).filter(
    (finding) => !shownKeys.has(getFindingKey(finding)),
  )
  if (newSecrets.length > 0) {
    throw pushNotConfirmed(newSecrets)
  }

  if (preview.incomingCommits > 0) {
    throw remoteHasChanges(preview.incomingCommits)
  }

  return { kind: 'ready', preview, commit }
}

async function buildPreview(
  context: HubContext,
  options: PushOptions,
  remote: { url: string; visibility: Visibility; record: RemoteRecord | undefined },
): Promise<{ preview: PushPreview; state: HubState }> {
  const { hubDir } = context
  const { url, visibility, record } = remote
  const approval = options.approval ?? {}

  const config = await loadConfigSafely(context)
  const branch = await readBranch(hubDir)
  const missingEntries = await findMissingIgnoredEntries(hubDir)
  const isGitignoreFixed = missingEntries.length > 0 && options.dryRun !== true
  if (isGitignoreFixed) {
    await addIgnoredEntries(hubDir)
  }

  const unignored = await findUnignoredEntries(hubDir)
  const clones = await findNestedClones(hubDir)
  const head = await findCommit(hubDir, 'HEAD')
  const tree = await writeHubTree(hubDir, [...unignored.map((entry) => entry.path), ...clones])
  const files = await listTree(hubDir, tree)
  const changes = compareTrees(await listTree(hubDir, head), files)
  const state: HubState = { head, tree, changes }

  const { baseCommit, incomingCommits } = await compareWithRemote(hubDir, branch, head)
  // Once the hub's own branch is on the server, the address is known to be right.
  const branchWarnings = baseCommit === undefined ? await checkOtherBranches(hubDir, head) : []
  const changedPaths = new Set(changes.map((change) => change.path))
  const newFiles = files.filter((file) => changedPaths.has(file.path))
  const content = await checkContent(hubDir, newFiles, head)

  const trackedClones = files.filter((file) => file.mode === NESTED_REPOSITORY_MODE)
  const allClones = [...clones, ...trackedClones.map((file) => file.path)]
  const cloneCheck = await checkNestedClones(allClones, config, context)
  const trackedMachineFiles = findMachineFiles(files)
  const problems = [
    ...trackedMachineFiles,
    ...content.problems.filter(
      (problem) => !trackedMachineFiles.some((tracked) => tracked.path === problem.path),
    ),
    // Missing lines go to the end of the file, where nothing can bring the files back.
    ...(missingEntries.length > 0 ? [] : unignored),
    ...cloneCheck.problems,
  ]

  const filesToSend = compareTrees(await listTree(hubDir, baseCommit), files)
  const snapshot = JSON.stringify([url, visibility, head, tree, baseCommit, content.secrets])
  const isShown = approval.snapshot === snapshot

  const preview: PushPreview = {
    url,
    repositoryName: getRepositoryName(url),
    branch,
    visibility,
    wasPrivate: record?.visibility === 'private',
    files: filesToSend.map((file) => ({ ...file, path: hideSecrets(file.path) })),
    hasUncommittedChanges: changes.length > 0,
    unpushedCommits: head === undefined ? 0 : await countUnpushedCommits(hubDir, head),
    incomingCommits,
    secrets: content.secrets,
    problems,
    warnings: [
      ...branchWarnings,
      ...missingEntries.map((path) => ({ kind: 'gitignore-updated' as const, path })),
      ...cloneCheck.warnings,
      ...findAbsolutePaths(config),
      ...content.warnings,
    ],
    needsVisibilityConsent: !isShown && !isVisibilityAccepted(visibility, record, approval),
    unconfirmedSecrets: isShown ? [] : findUnconfirmed(content.secrets, approval),
    snapshot,
  }

  return { preview, state }
}

function isVisibilityAccepted(
  visibility: Visibility,
  record: RemoteRecord | undefined,
  approval: PushApproval,
): boolean {
  // An answer about an unverified repository does not cover one that turned out to be public.
  const isRemembered = record?.visibility === visibility && record.isAccepted

  switch (visibility) {
    case 'local':
    case 'private':
      return true
    case 'public':
      return isRemembered || approval.allowPublic === true
    case 'unverified':
      return isRemembered || approval.allowUnverified === true
  }
}

function findUnconfirmed(secrets: SecretFinding[], approval: PushApproval): SecretFinding[] {
  const allowedPaths = (approval.allowedPaths ?? []).map((path) =>
    path.replaceAll('\\', '/').replace(/^\.\//, ''),
  )

  return secrets.filter((secret) => !allowedPaths.includes(secret.path))
}

function assertNotBlocked(
  problems: HubProblem[],
  secrets: SecretFinding[],
  visibility: Visibility,
): void {
  const isPublic = visibility === 'public'
  const hasBlockedSecrets = isPublic && secrets.length > 0
  if (problems.length > 0 || hasBlockedSecrets) {
    throw pushBlocked([...problems, ...secrets], isPublic)
  }
}

function assertMessageHasNoSecrets(message: string | undefined): void {
  const matches = findSecrets(message ?? '')
  if (matches.length > 0) {
    throw pushBlocked(
      matches.map((match) => ({ ...match, path: '--message' })),
      false,
    )
  }
}

// In seconds. Not 0: git takes it for an unknown time.
const OLD_INDEX_TIME = 1

// Collects the files in a separate index: until the push is approved, the user's own staged
// changes stay as they are, and what is checked is byte for byte what gets committed.
async function writeHubTree(hubDir: string, leftOut: string[]): Promise<string> {
  const indexFile = join(hubDir, PUSH_INDEX_FILE)
  const env = { GIT_INDEX_FILE: indexFile }
  const excluded = leftOut.map((path) => `:(exclude,literal)${path}`)

  try {
    // git compares the content of files newer than the index and trusts size and time of the rest.
    // An old time makes it compare them all: a quick edit after a commit may change neither.
    await copyFile(join(hubDir, '.git', 'index'), indexFile)
      .then(() => utimes(indexFile, OLD_INDEX_TIME, OLD_INDEX_TIME))
      .catch(ignoreMissing)
    await runGit(['add', '--all', '--', '.', ...excluded], hubDir, { env })

    return (await runGit(['write-tree'], hubDir, { env })).trim()
  } finally {
    await rm(indexFile, { force: true })
  }
}

async function compareWithRemote(
  hubDir: string,
  branch: string,
  head: string | undefined,
): Promise<{ baseCommit: string | undefined; incomingCommits: number }> {
  const remoteCommit = await findCommit(hubDir, `refs/remotes/origin/${branch}`)
  if (remoteCommit === undefined) {
    return { baseCommit: undefined, incomingCommits: 0 }
  }

  const baseCommit =
    head === undefined ? undefined : await findCommonCommit(hubDir, head, remoteCommit)
  if (baseCommit === undefined) {
    throw remoteHistoryUnrelated()
  }

  return {
    baseCommit,
    incomingCommits: await countCommits(hubDir, [remoteCommit, `^${baseCommit}`]),
  }
}

async function checkOtherBranches(
  hubDir: string,
  head: string | undefined,
): Promise<PushWarning[]> {
  const branch = await findUnrelatedBranch(hubDir, head)
  if (branch === undefined) {
    return []
  }

  return [{ kind: 'unrelated-branch', path: hideSecrets(branch) }]
}

async function commitTree(hubDir: string, state: HubState, options: PushOptions): Promise<void> {
  const message = options.message?.trim() || hideSecrets(describeChanges(state.changes))

  await assertGitIdentity(hubDir)
  // -i: only the index changes, so the files on disk do not have to match it.
  await runGit(['read-tree', '-m', '-i', state.tree], hubDir)
  await runGit(['commit', '--quiet', `--message=${message}`], hubDir, {
    canPrompt: options.canPrompt === true,
  })
}

// Sends the checked commit by its id, so a commit made meanwhile stays out.
async function sendCommit(
  hubDir: string,
  { url, branch }: PushPreview,
  commit: string,
  canPrompt: boolean,
): Promise<void> {
  const args = ['push', '--quiet', '--no-follow-tags', '--recurse-submodules=no']

  try {
    await runGit([...args, 'origin', `${commit}:refs/heads/${branch}`], hubDir, { canPrompt })
  } catch (error) {
    // Another computer may have pushed between the check and the push.
    await fetchOrigin(hubDir, url, canPrompt)
    const { incomingCommits } = await compareWithRemote(hubDir, branch, commit)
    if (incomingCommits > 0) {
      throw remoteHasChanges(incomingCommits)
    }

    asUnavailable(error)
  }

  const upstream = await runGitQuery(['config', '--get', `branch.${branch}.merge`], hubDir)
  if (upstream === undefined) {
    await runGit(['config', `branch.${branch}.remote`, 'origin'], hubDir)
    await runGit(['config', `branch.${branch}.merge`, `refs/heads/${branch}`], hubDir)
  }
}

// A YAML error quotes the broken line, which may hold a secret.
async function loadConfigSafely(context: HubContext): Promise<HubConfig> {
  try {
    return await loadHubConfig(context)
  } catch (error) {
    if (error instanceof HubError) {
      const { path } = error.details
      throw new HubError(error.code, hideSecrets(error.message), { path })
    }

    throw error
  }
}
