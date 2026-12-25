import { HubError } from '../../../platform/errors'
import { hideSecrets } from '../../secrets/find-secrets'

export function pullUnavailable(reason: string): HubError {
  const safeReason = hideSecrets(reason)

  return new HubError(
    'REMOTE_UNAVAILABLE',
    `Cannot reach the remote repository, nothing changed: ${safeReason}\nCheck the address, the network and your sign-in ("gh auth login" or Git Credential Manager).`,
    { reason: safeReason },
  )
}

export function pullHistoryUnrelated(): HubError {
  return new HubError(
    'REMOTE_HISTORY_UNRELATED',
    'The remote branch shares no history with this hub, nothing changed. To use the hub from the remote, clone it into a new folder with "git clone" and run "agents-hub init <folder>".',
  )
}

export function pullBlockedByLocalChanges(files: string[]): HubError {
  return new HubError(
    'REMOTE_LOCAL_CHANGES',
    [
      'Changes that are not committed are in the way, nothing changed:',
      ...files.map((file) => `  ${file}`),
      'Run "agents-hub push" to commit them, then pull again. Move files that git ignores out of the way yourself.',
    ].join('\n'),
    { files },
  )
}

export function pullConflict(files: string[], branch: string): HubError {
  return new HubError(
    'REMOTE_CONFLICT',
    [
      'Both computers changed the same files. The merge was cancelled, nothing changed:',
      ...files.map((file) => `  ${file}`),
      `To choose what to keep, run "git pull --no-rebase origin ${branch}" in the hub, edit these files and commit. Then run "agents-hub sync" and "agents-hub push".`,
    ].join('\n'),
    { files },
  )
}
