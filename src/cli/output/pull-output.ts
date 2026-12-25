import type { PullOutcome, PullPreview, SyncAfterPull } from '../../core/remote/pull-hub'
import { renderFileChanges } from './remote-output'
import { collectCopyWarnings, hasFailures, renderSync } from './sync-output'
import type { Theme } from './theme'

export function renderPullOutcome(outcome: PullOutcome, theme: Theme): string[] {
  const { preview } = outcome
  const { branch, files, incomingCommits } = preview
  const commits = `${incomingCommits} ${incomingCommits === 1 ? 'commit' : 'commits'}`

  switch (outcome.kind) {
    case 'nothing-to-pull':
      return [
        theme.muted(
          preview.isOnRemote
            ? 'Nothing to pull.'
            : `Nothing to pull yet: the remote has no branch "${branch}".`,
        ),
      ]
    case 'planned':
      return [
        `remote: ${theme.accent(preview.url)}`,
        `branch: ${branch}`,
        `new on the remote: ${commits}`,
        ...renderFileChanges(files, '"pull --dry-run --json" lists all', theme),
        ...renderObstacles(preview, theme),
        theme.warning('Dry run: no files changed.'),
      ]
    case 'pulled': {
      const note = preview.needsMerge ? ' and merged them with the commits of this computer' : ''
      return [
        theme.success(`pulled ${commits}${note}`),
        ...renderFileChanges(files, '"pull --json" lists all', theme),
      ]
    }
  }
}

function renderObstacles(preview: PullPreview, theme: Theme): string[] {
  const { blockingFiles, changedOnBothSides } = preview
  const lines: string[] = []

  if (blockingFiles.length > 0) {
    lines.push(
      theme.error('Pull would stop: these uncommitted files are in the way.'),
      ...blockingFiles.map((path) => theme.error(`  ! ${path}`)),
    )
  }
  if (preview.needsMerge) {
    lines.push('Pull would merge them with the commits of this computer.')
  }
  if (changedOnBothSides.length > 0) {
    lines.push(
      theme.warning('Changed on both sides, the merge may stop at them:'),
      ...changedOnBothSides.map((path) => theme.warning(`  ${path}`)),
    )
  }

  return lines
}

export function renderSyncAfterPull(sync: SyncAfterPull, theme: Theme): string[] {
  switch (sync.kind) {
    case 'synced':
      return renderSync(sync.targets, theme)
    case 'turned-off':
      return ['Autosync is off, the agents are not changed. Next: agents-hub sync']
    case 'failed':
      return []
  }
}

export function describeFailedSync(error: { code: string; message: string }): string {
  const lines = ['The files are in the hub, but the agents are not synced:', error.message]

  if (error.code === 'CONFIG_INVALID') {
    lines.push('If the other computer has a newer agents-hub, update it here too.')
  }
  lines.push('Then run "agents-hub sync".')

  return lines.join('\n')
}

export function hasFailedSync(sync: SyncAfterPull | undefined): boolean {
  if (sync === undefined || sync.kind === 'turned-off') {
    return false
  }

  return sync.kind === 'failed' || hasFailures(sync.targets)
}

export function toPullJson(
  outcome: PullOutcome,
  sync: SyncAfterPull | undefined,
): Record<string, unknown> {
  const { url, branch, incomingCommits, files, needsMerge } = outcome.preview
  const common = { status: outcome.kind, url, branch, commits: incomingCommits, files, needsMerge }

  if (outcome.kind === 'planned') {
    const { blockingFiles, changedOnBothSides } = outcome.preview
    return { ...common, blockingFiles, changedOnBothSides, isBlocked: blockingFiles.length > 0 }
  }
  if (outcome.kind !== 'pulled' || sync === undefined) {
    return common
  }

  const pulled = { ...common, commit: outcome.commit, sync: sync.kind }
  switch (sync.kind) {
    case 'synced':
      return { ...pulled, targets: sync.targets, warnings: collectCopyWarnings(sync.targets) }
    case 'turned-off':
      return { ...pulled, targets: [], warnings: [] }
    case 'failed': {
      const { code, message, details } = sync.error
      return { ...pulled, targets: [], warnings: [], error: { code, message, details } }
    }
  }
}
