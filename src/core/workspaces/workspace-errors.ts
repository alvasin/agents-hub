import { HubError } from '../../platform/errors'

export function skillNotFound(workspace: string, skill: string): HubError {
  return new HubError(
    'SKILL_NOT_FOUND',
    `Workspace "${workspace}" lists skill "${skill}", which was not found in the hub`,
    { workspace, skill },
  )
}

export function instructionNotFound(workspace: string, file: string, path: string): HubError {
  return new HubError(
    'INSTRUCTION_NOT_FOUND',
    `Workspace "${workspace}" lists instruction file "${file}", which does not exist: ${path}`,
    { workspace, file, path },
  )
}
