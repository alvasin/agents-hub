import { HubError } from '../../../platform/errors'
import { type HubConfig, loadHubConfig } from '../../config/load-config'
import type { HubContext } from '../../context'
import { addIgnoredEntries, findMissingIgnoredEntries } from '../../init/init-hub'
import { hideSecrets } from '../../secrets/find-secrets'
import {
  compareTrees,
  countUnpushedCommits,
  type FileChange,
  findCommit,
  findUnrelatedBranch,
  listTree,
  NESTED_REPOSITORY_MODE,
  readBranch,
} from '../hub-repository'
import { getRepositoryName, type RemoteRecord, type Visibility } from '../remote-visibility'
import {
  checkContent,
  checkNestedClones,
  findAbsolutePaths,
  findMachineFiles,
  findNestedClones,
  findUnignoredEntries,
  type HubProblem,
  type PushWarning,
  type SecretFinding,
} from './check-push'
import { compareWithRemote } from './compare-with-remote'
import { findUnconfirmed, isVisibilityAccepted, type PushApproval } from './push-approval'
import { writeHubTree } from './write-hub-tree'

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

export interface PreviewOptions {
  dryRun?: boolean
  approval?: PushApproval
}

export interface HubState {
  head: string | undefined
  // The hub's files as a commit would store them.
  tree: string
  changes: FileChange[]
}

export async function buildPreview(
  context: HubContext,
  options: PreviewOptions,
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
