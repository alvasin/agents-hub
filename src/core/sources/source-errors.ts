import { HubError } from '../../platform/errors'

export function gitNotFound(): HubError {
  return new HubError(
    'GIT_NOT_FOUND',
    'git is not installed or not on PATH: it is needed to download remote skill sources',
  )
}

export function sourceUnavailable(sourceId: string, reason: string): HubError {
  return new HubError(
    'SOURCE_UNAVAILABLE',
    `Cannot download source "${sourceId}", nothing was changed: ${reason}`,
    { sourceId, reason },
  )
}

export function sourceNotRestored(sourceId: string): HubError {
  return new HubError(
    'SOURCE_NOT_RESTORED',
    `Source "${sourceId}" is not downloaded yet: run "agents-hub sync" to download it (a dry run never downloads)`,
    { sourceId },
  )
}

export function lockInvalid(path: string, reason: string): HubError {
  return new HubError('LOCK_INVALID', `Invalid lock file ${path}: ${reason}`, { path, reason })
}

export function sourceExists(sourceId: string): HubError {
  return new HubError('SOURCE_EXISTS', `Source "${sourceId}" is already in the config`, {
    sourceId,
  })
}

export function sourceUnknown(query: string, known: string[]): HubError {
  let knownList = 'none'
  if (known.length > 0) {
    knownList = known.join(', ')
  }

  return new HubError('SOURCE_UNKNOWN', `Unknown source "${query}". Sources: ${knownList}`, {
    query,
    known,
  })
}
