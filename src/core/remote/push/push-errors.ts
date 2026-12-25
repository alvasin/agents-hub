import { HubError } from '../../../platform/errors'

export interface FoundProblem {
  kind: string
  path: string
  line?: number
  commit?: string
}

export function remotePublic(url: string, files: string[]): HubError {
  return new HubError(
    'REMOTE_PUBLIC',
    `${url} is public, nothing was sent: anyone on the internet would see the skills, the instructions and any secrets in them. Make the repository private, or confirm by running "agents-hub push" in a terminal or with --allow-public.`,
    { url, files },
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
