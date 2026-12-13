import type { z } from 'zod'
import { HubError } from '../../platform/errors'

export function configNotFound(path: string): HubError {
  return new HubError('CONFIG_NOT_FOUND', `Config file not found: ${path}`, { path })
}

export function configInvalidYaml(path: string, reason: string): HubError {
  return new HubError('CONFIG_INVALID_YAML', `Cannot read ${path}: ${reason}`, { path })
}

export function configInvalid(path: string, error: z.ZodError, readableError: string): HubError {
  const issues = error.issues.map((issue) => ({
    path: issue.path.join('.'),
    message: issue.message,
  }))

  return new HubError('CONFIG_INVALID', `Invalid config ${path}:\n${readableError}`, {
    path,
    issues,
  })
}

export function duplicateTarget(id: string, file: string): HubError {
  return new HubError(
    'CONFIG_DUPLICATE_TARGET',
    `Target "${id}" is declared twice in ${file}. Give each target a unique "id".`,
    { id, file },
  )
}

export function unknownWorkspace(targetId: string, workspace: string, file: string): HubError {
  return new HubError(
    'CONFIG_UNKNOWN_WORKSPACE',
    `Target "${targetId}" uses workspace "${workspace}", which is not declared in ${file}`,
    { targetId, workspace },
  )
}
