import type { FileChange } from '../../core/remote/hub-repository'
import type { PushWarning } from '../../core/remote/push/check-push'
import type { PushPreview } from '../../core/remote/push/preview-push'
import { describeFinding } from '../../core/remote/push/push-errors'
import type { PushOutcome } from '../../core/remote/push/push-hub'
import { describeNewCommits } from '../../core/remote/remote-errors'
import type { RemoteSetup } from '../../core/remote/setup-remote'
import type { ColorRole, Theme } from './theme'

const MAX_LISTED_FILES = 50

const VISIBILITY_TEXT = {
  public: 'public',
  private: 'private',
  local: 'on this computer or network',
  unverified: 'visibility not checked',
  unknown: 'visibility could not be checked now',
} satisfies Record<RemoteSetup['visibility'], string>

const CHANGE_ROLE = {
  added: 'success',
  changed: 'warning',
  deleted: 'error',
} satisfies Record<FileChange['change'], ColorRole>

const WARNING_TEXT = {
  'git-clone':
    'a git clone, not sent; other computers get it after "agents-hub add <owner/repo or url>"',
  'absolute-path': 'an absolute path in the config, other computers may not have it',
  'large-file': 'larger than 50 MB, the server may refuse it',
  'gitignore-updated': 'missing in .gitignore, push adds it',
  'unrelated-branch':
    'a branch with other content is already in this repository, check that the address is right',
} satisfies Record<PushWarning['kind'], string>

export function renderRemoteSetup(setup: RemoteSetup, isDryRun: boolean, theme: Theme): string[] {
  const lines = [`remote: ${theme.accent(setup.url)} (${VISIBILITY_TEXT[setup.visibility]})`]

  if (setup.visibility === 'public') {
    lines.push(
      theme.warning('warning: this repository is public, everyone will see what you push to it'),
    )
  }
  if (!setup.created) {
    lines.push(theme.muted('already connected, nothing changed'))
  }
  if (isDryRun) {
    lines.push(theme.warning('Dry run: nothing changed.'))
  } else {
    lines.push(theme.muted('Next: agents-hub push'))
  }

  return lines
}

export function renderPushPreview(preview: PushPreview, theme: Theme): string[] {
  const { url, visibility, branch, files, unpushedCommits, secrets, problems } = preview
  const lines = [
    `remote: ${theme.accent(url)} (${VISIBILITY_TEXT[visibility]})`,
    `branch: ${branch}`,
  ]

  if (unpushedCommits > 0) {
    lines.push(`commits made earlier and not sent yet: ${unpushedCommits}`)
  }
  lines.push(...renderFileChanges(files, '"push --dry-run --json" lists all', theme))

  for (const finding of [...problems, ...secrets]) {
    lines.push(theme.error(`  ! ${describeFinding(finding)}`))
  }
  for (const { kind, path } of preview.warnings) {
    lines.push(theme.warning(`  warning: ${path}: ${WARNING_TEXT[kind]}`))
  }
  if (visibility === 'public') {
    lines.push(
      theme.warning(
        'This repository is public. The check finds known kinds of secrets, not all of them.',
      ),
    )
  }

  return lines
}

export function renderFileChanges(files: FileChange[], hint: string, theme: Theme): string[] {
  const lines = files
    .slice(0, MAX_LISTED_FILES)
    .map(({ path, change }) => `  ${theme[CHANGE_ROLE[change]](change.padEnd(7))} ${path}`)

  if (files.length > MAX_LISTED_FILES) {
    lines.push(theme.muted(`  and ${files.length - MAX_LISTED_FILES} more, ${hint}`))
  }

  return lines
}

export function renderPushOutcome(outcome: PushOutcome, theme: Theme): string[] {
  const { preview } = outcome

  switch (outcome.kind) {
    case 'needs-approval':
      return renderPushPreview(preview, theme)
    case 'nothing-to-push':
      return [theme.muted('Nothing to push.'), ...renderIncoming(preview, theme)]
    case 'planned':
      return [
        ...renderPushPreview(preview, theme),
        ...renderIncoming(preview, theme),
        ...renderObstacles(preview, theme),
        theme.warning('Dry run: nothing was committed or sent.'),
      ]
    case 'pushed': {
      const noun = outcome.pushedCommits === 1 ? 'commit' : 'commits'
      return [
        ...renderPushPreview(preview, theme),
        theme.success(`pushed ${outcome.pushedCommits} ${noun}`),
      ]
    }
  }
}

function renderIncoming({ incomingCommits }: PushPreview, theme: Theme): string[] {
  if (incomingCommits === 0) {
    return []
  }

  return [
    theme.warning(`The remote has ${describeNewCommits(incomingCommits)}: run "agents-hub pull".`),
  ]
}

function renderObstacles(preview: PushPreview, theme: Theme): string[] {
  if (isPushBlocked(preview)) {
    return [theme.error('Push would stop: fix what is marked with "!" first.')]
  }

  const lines: string[] = []
  if (preview.needsVisibilityConsent) {
    lines.push(theme.warning('Push would ask you to confirm who can see this repository.'))
  }
  if (preview.unconfirmedSecrets.length > 0) {
    lines.push(theme.warning('Push would ask about the possible secrets marked with "!".'))
  }

  return lines
}

function isPushBlocked({ problems, secrets, visibility }: PushPreview): boolean {
  return problems.length > 0 || (visibility === 'public' && secrets.length > 0)
}

export function toPushJson(outcome: PushOutcome): Record<string, unknown> {
  const { preview } = outcome
  const { url, branch, visibility, files, warnings } = preview
  const common = { status: outcome.kind, url, branch, visibility, files, warnings }

  if (outcome.kind === 'pushed') {
    const { commit, pushedCommits } = outcome
    return { ...common, commit, pushedCommits, findings: preview.secrets }
  }
  if (outcome.kind === 'nothing-to-push') {
    return { ...common, commit: null, pushedCommits: 0, incomingCommits: preview.incomingCommits }
  }

  return {
    ...common,
    unpushedCommits: preview.unpushedCommits,
    incomingCommits: preview.incomingCommits,
    findings: [...preview.problems, ...preview.secrets],
    isBlocked: isPushBlocked(preview),
    needsVisibilityConsent: preview.needsVisibilityConsent,
  }
}
