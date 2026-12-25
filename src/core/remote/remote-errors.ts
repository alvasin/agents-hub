import { HubError } from '../../platform/errors'
import { hideSecrets } from '../secrets/find-secrets'

export function hubNotGit(hubDir: string): HubError {
  return new HubError(
    'HUB_NOT_GIT',
    `The hub ${hubDir} is not a git repository: run "agents-hub remote setup <url>"`,
    { hubDir },
  )
}

export function hubInsideRepository(hubDir: string, repositoryDir: string): HubError {
  return new HubError(
    'HUB_INSIDE_REPOSITORY',
    `The hub ${hubDir} is inside another git repository (${repositoryDir}). Move the hub out of it, or save it together with that repository.`,
    { hubDir, repositoryDir },
  )
}

export function hubBranchMissing(): HubError {
  return new HubError(
    'HUB_BRANCH_MISSING',
    'The hub repository is not on a branch: switch to one with "git switch <branch>"',
  )
}

export function hubOperationInProgress(): HubError {
  return new HubError(
    'HUB_OPERATION_IN_PROGRESS',
    'The hub repository has an unfinished merge, rebase or conflict: finish or abort it first',
  )
}

export function gitIdentityMissing(): HubError {
  return new HubError(
    'GIT_IDENTITY_MISSING',
    [
      'git does not know who makes the commit. Run:',
      '  git config --global user.name "Your Name"',
      '  git config --global user.email "you@example.com"',
    ].join('\n'),
  )
}

export function gitFailed(reason: string): HubError {
  const safeReason = hideSecrets(reason)

  return new HubError('HUB_GIT_FAILED', `git failed in the hub: ${safeReason}`, {
    reason: safeReason,
  })
}

export function remoteMissing(): HubError {
  return new HubError(
    'REMOTE_MISSING',
    'The hub has no git remote "origin": run "agents-hub remote setup <url>"',
  )
}

export function remoteExists(url: string): HubError {
  const safeUrl = hideSecrets(url)

  return new HubError(
    'REMOTE_EXISTS',
    `The hub already has another remote: ${safeUrl}. To replace it, run "git remote remove origin" in the hub first.`,
    { url: safeUrl },
  )
}

export function remoteHasSeveralUrls(): HubError {
  return new HubError(
    'REMOTE_SEVERAL_URLS',
    'The remote "origin" fetches from one address and pushes to another, or has several of them. Leave one: agents-hub checks and sends to a single repository.',
  )
}

// The address is not repeated: it holds the secret.
export function remoteUrlHasPassword(): HubError {
  return new HubError(
    'REMOTE_URL_HAS_PASSWORD',
    'The remote address contains a password or a token. Use an address without it and let git sign you in: Git Credential Manager, "gh auth login" or an ssh key.',
  )
}

export function remoteUnavailable(reason: string): HubError {
  const safeReason = hideSecrets(reason)

  return new HubError(
    'REMOTE_UNAVAILABLE',
    `Cannot reach the remote repository, nothing was sent: ${safeReason}\nCheck the address, the network and your sign-in ("gh auth login" or Git Credential Manager).`,
    { reason: safeReason },
  )
}

export function describeNewCommits(count: number): string {
  return count === 1 ? '1 new commit' : `${count} new commits`
}

export function remoteHasChanges(commitCount: number): HubError {
  return new HubError(
    'REMOTE_HAS_CHANGES',
    `The remote has ${describeNewCommits(commitCount)}, nothing was sent. Your changes are committed on this computer. Run "agents-hub pull", then push again.`,
    { commits: commitCount },
  )
}

export function remoteHistoryUnrelated(): HubError {
  return new HubError(
    'REMOTE_HISTORY_UNRELATED',
    'The remote branch has other content that shares no history with this hub, nothing was sent. Use an empty repository.',
  )
}

export function remoteVisibilityUnknown(url: string, reason: string): HubError {
  return new HubError(
    'REMOTE_VISIBILITY_UNKNOWN',
    `Cannot check who can see ${url}, nothing was sent: ${reason}. Try again later. With an ssh address, the https address of the same repository may help.`,
    { url, reason },
  )
}
