import { HubError } from '../../platform/errors'
import { hideSecrets } from './find-secrets'

export interface FoundProblem {
  kind: string
  path: string
  line?: number
  commit?: string
}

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
    `The remote has ${describeNewCommits(commitCount)}, nothing was sent. Your changes are committed on this computer. Run "git pull" in the hub, then push again.`,
    { commits: commitCount },
  )
}

export function remoteHistoryUnrelated(): HubError {
  return new HubError(
    'REMOTE_HISTORY_UNRELATED',
    'The remote branch has other content that shares no history with this hub, nothing was sent. Use an empty repository.',
  )
}

export function remotePublic(url: string, files: string[]): HubError {
  return new HubError(
    'REMOTE_PUBLIC',
    `${url} is public, nothing was sent: anyone on the internet would see the skills, the instructions and any secrets in them. Make the repository private, or confirm by running "agents-hub push" in a terminal or with --allow-public.`,
    { url, files },
  )
}

export function remoteVisibilityUnknown(url: string, reason: string): HubError {
  return new HubError(
    'REMOTE_VISIBILITY_UNKNOWN',
    `Cannot check who can see ${url}, nothing was sent: ${reason}. Try again later. With an ssh address, the https address of the same repository may help.`,
    { url, reason },
  )
}

export function remoteNotVerified(url: string, files: string[]): HubError {
  return new HubError(
    'REMOTE_VISIBILITY_UNKNOWN',
    `Cannot check who can see ${url}, nothing was sent. If it is open, everyone sees the skills and secrets. Confirm by running "agents-hub push" in a terminal or with --allow-unverified.`,
    { url, reason: 'the server does not serve git over https', files },
  )
}

export function pushBlocked(findings: FoundProblem[], isPublic: boolean): HubError {
  const lines = findings.map((finding) => `  ${describeFinding(finding)}`)
  if (isPublic) {
    lines.push('The repository is public: secrets are never sent there.')
  }
  lines.push(...getHints(findings))

  return new HubError(
    'PUSH_BLOCKED',
    ['The check before the push failed, nothing was sent:', ...lines].join('\n'),
    { findings },
  )
}

export function pushNotConfirmed(findings: FoundProblem[]): HubError {
  const lines = findings.map((finding) => `  ${describeFinding(finding)}`)

  return new HubError(
    'PUSH_NOT_CONFIRMED',
    [
      'Possible secrets found, nothing was sent:',
      ...lines,
      ...getHints(findings),
      'To send them anyway, run "agents-hub push" in a terminal or name each file: --allow <path>',
    ].join('\n'),
    { findings },
  )
}

const FINDING_TEXT: Record<string, string> = {
  'secret-file': 'a file that usually holds secrets',
  'private-key': 'private key',
  'github-token': 'GitHub token',
  'gitlab-token': 'GitLab token',
  'anthropic-key': 'Anthropic API key',
  'openai-key': 'OpenAI API key',
  'aws-key': 'AWS access key',
  'slack-token': 'Slack token',
  'google-key': 'Google API key',
  'npm-token': 'npm token',
  'url-password': 'password in a URL',
  'unchecked-file': 'cannot be checked for secrets (too large or kept in Git LFS)',
  'machine-file': 'belongs to this computer only, but git tracks it',
  'not-ignored': '.gitignore does not exclude it: remove the line that brings it back',
  'skill-clone':
    'a git clone that a workspace lists by name; other computers would not get it. Add it with "agents-hub add <url>" instead',
}

export function describeFinding(finding: FoundProblem): string {
  const line = finding.line === undefined ? '' : `:${finding.line}`
  const commit = finding.commit === undefined ? '' : ` (in commit ${finding.commit.slice(0, 7)})`

  return `${finding.path}${line}: ${FINDING_TEXT[finding.kind] ?? finding.kind}${commit}`
}

function getHints(findings: FoundProblem[]): string[] {
  const hints: string[] = []

  const isInHistory = findings.some((finding) => finding.commit !== undefined)
  if (isInHistory) {
    hints.push(
      'Deleting it in a new commit is not enough: revoke the secret and rewrite the commits that hold it.',
    )
  }

  const isTracked = findings.some(({ kind, commit }) => kind === 'machine-file' && !commit)
  if (isTracked) {
    hints.push('To stop tracking a file and keep it on disk: git rm -r --cached <path>')
  }

  return hints
}
