import { join } from 'node:path'
import { runGit, runGitQuery } from '../../platform/git'
import { inspectPath } from '../../platform/links/inspect'
import { ProcessError } from '../../platform/run-process'
import { hasGitRepository } from '../init/git-hooks'
import {
  gitIdentityMissing,
  hubBranchMissing,
  hubInsideRepository,
  hubNotGit,
  hubOperationInProgress,
  remoteHasSeveralUrls,
  remoteMissing,
  remoteUnavailable,
  remoteUrlHasPassword,
} from './remote-errors'
import { hasPassword } from './remote-visibility'

const OPERATION_MARKERS = [
  'MERGE_HEAD',
  'CHERRY_PICK_HEAD',
  'REVERT_HEAD',
  'rebase-merge',
  'rebase-apply',
]
const DELETED_MODE = '000000'
export const NESTED_REPOSITORY_MODE = '160000'

export interface TreeFile {
  path: string
  mode: string
  id: string
}

export interface CommittedFile extends TreeFile {
  commit: string
}

export type FileChange = { path: string; change: 'added' | 'changed' | 'deleted' }

// Always checked first: without its own .git, git would act on the repository around the hub.
export async function assertHubRepository(hubDir: string): Promise<void> {
  if (!(await hasGitRepository(hubDir))) {
    throw hubNotGit(hubDir)
  }
}

// A new repository inside another one would confuse both.
// existingDir is the hub or, while it does not exist yet, the closest folder above it.
export async function assertOutsideRepository(hubDir: string, existingDir: string): Promise<void> {
  let repositoryDir: string
  try {
    repositoryDir = (await runGit(['rev-parse', '--show-toplevel'], existingDir)).trim()
  } catch (error) {
    if (error instanceof ProcessError) {
      return
    }

    throw error
  }

  throw hubInsideRepository(hubDir, repositoryDir)
}

export async function assertNoOperationInProgress(hubDir: string): Promise<void> {
  for (const marker of OPERATION_MARKERS) {
    const state = await inspectPath(join(hubDir, '.git', marker))
    if (state.kind !== 'missing') {
      throw hubOperationInProgress()
    }
  }

  // A conflict after "git stash pop" leaves no marker.
  const unmerged = await runGit(['ls-files', '--unmerged'], hubDir)
  if (unmerged !== '') {
    throw hubOperationInProgress()
  }
}

export interface OriginAddress {
  // As written in the git config.
  configuredUrl: string
  // Where git push really connects: url.insteadOf and pushInsteadOf may replace the address.
  url: string
}

export async function findOrigin(hubDir: string): Promise<OriginAddress | undefined> {
  const configured = await runGitQuery(['config', '--get-all', 'remote.origin.url'], hubDir)
  if (configured === undefined) {
    return undefined
  }

  const separate = await runGitQuery(['config', '--get-all', 'remote.origin.pushurl'], hubDir)
  const effective = await runGit(['remote', 'get-url', '--all', '--push', 'origin'], hubDir)
  if ([configured, separate ?? '', effective].some((urls) => hasPassword(urls.trim()))) {
    throw remoteUrlHasPassword()
  }

  const configuredUrl = configured.trim()
  const hasSeparatePushUrl = separate !== undefined && separate.trim() !== configuredUrl
  if (hasSeparatePushUrl || configuredUrl.includes('\n')) {
    throw remoteHasSeveralUrls()
  }

  return { configuredUrl, url: effective.trim() }
}

export async function readOriginUrl(hubDir: string): Promise<string> {
  const origin = await findOrigin(hubDir)
  if (origin === undefined) {
    throw remoteMissing()
  }

  return origin.url
}

export async function readBranch(hubDir: string): Promise<string> {
  const ref = await runGitQuery(['symbolic-ref', '--quiet', 'HEAD'], hubDir)
  if (ref === undefined) {
    throw hubBranchMissing()
  }

  return ref.trim().replace(/^refs\/heads\//, '')
}

export async function assertGitIdentity(hubDir: string): Promise<void> {
  for (const key of ['user.name', 'user.email']) {
    const value = await runGitQuery(['config', '--get', key], hubDir)
    if (value === undefined || value.trim() === '') {
      throw gitIdentityMissing()
    }
  }
}

// Afterwards refs/remotes/origin matches the server exactly. Without --prune, refs left from
// another address would make unsent commits look sent, and they would not be checked.
export async function fetchOrigin(hubDir: string, url: string, canPrompt: boolean): Promise<void> {
  const args = ['--quiet', '--prune', '--no-tags', '--no-recurse-submodules']
  const refs = '+refs/heads/*:refs/remotes/origin/*'

  await runGit(['fetch', ...args, url, refs], hubDir, { canPrompt }).catch(asUnavailable)
}

export function asUnavailable(error: unknown): never {
  if (error instanceof ProcessError) {
    throw remoteUnavailable(error.failure.message)
  }

  throw error
}

// Undefined when the branch, or the hub's first commit, does not exist yet.
export async function findCommit(hubDir: string, ref: string): Promise<string | undefined> {
  const commit = await runGitQuery(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], hubDir)

  return commit?.trim()
}

export async function findCommonCommit(
  hubDir: string,
  first: string,
  second: string,
): Promise<string | undefined> {
  return (await runGitQuery(['merge-base', first, second], hubDir))?.trim()
}

export async function listRemoteBranches(hubDir: string): Promise<string[]> {
  const args = ['for-each-ref', '--format=%(refname:lstrip=3)', 'refs/remotes/origin']

  return (await runGit(args, hubDir)).split('\n').filter((branch) => branch !== '')
}

// A branch of the server that shares no history with the hub: a sign of someone else's repository.
export async function findUnrelatedBranch(
  hubDir: string,
  head: string | undefined,
): Promise<string | undefined> {
  for (const branch of await listRemoteBranches(hubDir)) {
    const ref = `refs/remotes/origin/${branch}`
    const isRelated =
      head !== undefined && (await findCommonCommit(hubDir, head, ref)) !== undefined
    if (!isRelated) {
      return branch
    }
  }

  return undefined
}

export async function countUnpushedCommits(hubDir: string, commit: string): Promise<number> {
  return countCommits(hubDir, [commit, '--not', '--remotes=origin'])
}

export async function countCommits(hubDir: string, range: string[]): Promise<number> {
  const args = ['--no-replace-objects', 'rev-list', '--count', ...range]

  return Number(await runGit(args, hubDir))
}

export async function listTree(hubDir: string, tree: string | undefined): Promise<TreeFile[]> {
  if (tree === undefined) {
    return []
  }

  const output = await runGit(['--no-replace-objects', 'ls-tree', '-r', '-z', tree], hubDir)

  return splitByNul(output).map((entry) => {
    const [, mode = '', id = '', path = ''] =
      /^(\d+) \w+ ([0-9a-f]+)\t(.*)$/s.exec(entry) ?? failToParse(entry)

    return { path, mode, id }
  })
}

export function compareTrees(before: TreeFile[], after: TreeFile[]): FileChange[] {
  const oldFiles = new Map(before.map((file) => [file.path, file]))
  const newPaths = new Set(after.map((file) => file.path))
  const changes: FileChange[] = []

  for (const file of after) {
    const oldFile = oldFiles.get(file.path)
    if (oldFile === undefined) {
      changes.push({ path: file.path, change: 'added' })
    } else if (oldFile.id !== file.id || oldFile.mode !== file.mode) {
      changes.push({ path: file.path, change: 'changed' })
    }
  }
  for (const { path } of before) {
    if (!newPaths.has(path)) {
      changes.push({ path, change: 'deleted' })
    }
  }

  return changes
}

// Every version of every file in commits the server does not have. A secret that a later
// commit deleted is still sent with the history.
export async function listUnpushedFiles(hubDir: string, commit: string): Promise<CommittedFile[]> {
  const output = await runGit(
    [
      ...['--no-replace-objects', '-c', 'log.showRoot=true', 'log'],
      // -c shows for a merge only what differs from every parent, such as a resolved conflict.
      ...[
        '--raw',
        '-c',
        '-z',
        '--no-color',
        '--no-show-signature',
        '--no-abbrev',
        '--no-renames',
        '--ignore-submodules=none',
      ],
      ...['--format=%H', commit, '--not', '--remotes=origin'],
    ],
    hubDir,
  )

  return parseRawLog(output)
}

export async function listUnpushedMessages(
  hubDir: string,
  commit: string,
): Promise<{ commit: string; message: string }[]> {
  const output = await runGit(
    [
      ...[
        '--no-replace-objects',
        'log',
        '-z',
        '--no-color',
        '--no-show-signature',
        '--format=%H%n%B',
      ],
      ...[commit, '--not', '--remotes=origin'],
    ],
    hubDir,
  )

  return splitByNul(output).map((entry) => {
    const lineEnd = entry.indexOf('\n')
    return { commit: entry.slice(0, lineEnd), message: entry.slice(lineEnd + 1) }
  })
}

// Files git tracks that differ from the last commit, staged or not.
export async function listUncommittedFiles(hubDir: string): Promise<string[]> {
  const output = await runGit(
    [
      ...['--no-optional-locks', 'status', '--porcelain=v1', '-z', '--no-renames'],
      ...['--untracked-files=no', '--ignore-submodules=dirty'],
    ],
    hubDir,
  )
  const statusLength = 'XY '.length

  return splitByNul(output).map((entry) => entry.slice(statusLength))
}

// Ignored files included. A nested git clone is one entry, its folder.
export async function listUntrackedFiles(hubDir: string): Promise<string[]> {
  const output = await runGit(['ls-files', '--others', '-z'], hubDir)

  return splitByNul(output).map((path) => path.replace(/\/$/, ''))
}

export async function listUnmergedFiles(hubDir: string): Promise<string[]> {
  const output = await runGit(['diff', '--name-only', '--diff-filter=U', '-z'], hubDir)

  return [...new Set(splitByNul(output))]
}

// Entries are "<commit>", then pairs of ":<modes> <ids> <status>" and a path.
// A merge has one more colon, mode and id for each extra parent.
function parseRawLog(output: string): CommittedFile[] {
  const files: CommittedFile[] = []
  const entries = splitByNul(output)
  let commit = ''

  for (let index = 0; index < entries.length; index += 1) {
    const entry = (entries[index] ?? '').trimStart()
    if (!entry.startsWith(':')) {
      commit = entry === '' ? commit : entry
      continue
    }

    const parentCount = entry.lastIndexOf(':') + 1
    const fields = entry.slice(parentCount).split(' ')
    const mode = fields[parentCount]
    const id = fields[parentCount * 2 + 1]
    const path = entries[index + 1]
    if (mode === undefined || id === undefined || path === undefined) {
      return failToParse(entry)
    }

    index += 1
    if (mode !== DELETED_MODE) {
      files.push({ path, mode, id, commit })
    }
  }

  return files
}

function splitByNul(output: string): string[] {
  return output.split('\0').filter((entry) => entry !== '')
}

// Skipping an unknown line would leave a file unchecked.
function failToParse(entry: string): never {
  throw new Error(`unexpected output of git: ${entry.slice(0, 200)}`)
}
