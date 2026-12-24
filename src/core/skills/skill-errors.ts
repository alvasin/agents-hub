import { HubError } from '../../platform/errors'

export function skillUnknown(name: string): HubError {
  return new HubError('SKILL_UNKNOWN', `Unknown skill "${name}"`, { name })
}

export function workspaceRequired(names: string[], requested?: string): HubError {
  return new HubError('SKILL_WORKSPACE', 'Choose a valid workspace with --workspace <name>', {
    names,
    requested,
  })
}

export function removalNotConfirmed(name: string, targetIds: string[]): HubError {
  let message = `Removing "${name}" needs a confirmation, pass --yes`
  if (targetIds.length > 0) {
    message += `. Folders with this name in ${targetIds.join(', ')} go to backups too`
  }

  return new HubError('SKILL_CONFIRM', message, { name, targetIds })
}

export function skillOutsideHub(name: string): HubError {
  return new HubError('SKILL_OUTSIDE_HUB', `Skill "${name}" is outside the hub`, { name })
}

export function sourceWouldBeEmpty(sourceId: string): HubError {
  return new HubError(
    'SKILL_SOURCE_EMPTY',
    `No skills would remain; use agents-hub remove ${sourceId}`,
    { sourceId },
  )
}
