import { runGit, runGitQuery } from '../../../platform/git'
import { ProcessError } from '../../../platform/run-process'
import type { HubContext } from '../../context'
import { hideSecrets } from '../../secrets/find-secrets'
import { withSyncLock } from '../../state/sync-lock'
import {
  assertGitIdentity,
  assertHubRepository,
  assertNoOperationInProgress,
  asUnavailable,
  countUnpushedCommits,
  fetchOrigin,
  findCommit,
  readOriginUrl,
} from '../hub-repository'
import { gitFailed, remoteHasChanges } from '../remote-errors'
import {
  checkVisibility,
  type RemoteRecord,
  readRemoteRecord,
  type Visibility,
  type VisibilityProbe,
  writeRemoteRecord,
} from '../remote-visibility'
import { checkContent, getFindingKey } from './check-push'
import { describeChanges } from './commit-message'
import { compareWithRemote } from './compare-with-remote'
import { buildPreview, type HubState, type PushPreview } from './preview-push'
import {
  assertMessageHasNoSecrets,
  assertNotBlocked,
  findUnconfirmed,
  type PushApproval,
} from './push-approval'
import { pushNotConfirmed } from './push-errors'

export interface PushOptions {
  message?: string
  dryRun?: boolean
  approval?: PushApproval
  // Whether git may ask for a password in the terminal.
  canPrompt?: boolean
  probe?: VisibilityProbe
}

export type PushOutcome =
  | { kind: 'nothing-to-push' | 'planned' | 'needs-approval'; preview: PushPreview }
  | { kind: 'pushed'; preview: PushPreview; commit: string; pushedCommits: number }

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
