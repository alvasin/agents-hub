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

export function localRemovalNotConfirmed(name: string): HubError {
  return new HubError(
    'SKILL_CONFIRM',
    'Removing a local skill requires --yes in non-interactive mode',
    { name },
  )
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

export function skillExists(name: string): HubError {
  return new HubError('SKILL_EXISTS', `The hub already has a skill named "${name}"`, { name })
}

export function agentSkillUnknown(name: string, targetId?: string): HubError {
  const where = targetId === undefined ? 'any agent' : `target "${targetId}"`

  return new HubError('AGENT_SKILL_UNKNOWN', `No agent skill "${name}" in ${where}`, {
    name,
    targetId,
  })
}

export function agentSkillAmbiguous(name: string, targetIds: string[]): HubError {
  return new HubError(
    'AGENT_SKILL_AMBIGUOUS',
    `Several agents have a skill named "${name}"; choose one with --from <target>`,
    { name, targetIds },
  )
}
