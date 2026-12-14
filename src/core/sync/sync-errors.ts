import { HubError } from '../../platform/errors'

export function manifestInvalid(path: string, reason: string): HubError {
  return new HubError(
    'SYNC_MANIFEST_INVALID',
    `Cannot read the manifest ${path}: ${reason}. It lists what the hub created, so the hub stops instead of starting over. Fix or restore the file.`,
    { path },
  )
}

export function pathOutsideHome(targetId: string, path: string, home: string): HubError {
  return new HubError(
    'SYNC_PATH_OUTSIDE_HOME',
    `Target "${targetId}" refers to ${path}, which is outside its home ${home}. Nothing was changed.`,
    { targetId, path, home },
  )
}

export function unknownTarget(targetId: string, known: string[]): HubError {
  let knownList = 'none'
  if (known.length > 0) {
    knownList = known.join(', ')
  }

  return new HubError(
    'SYNC_UNKNOWN_TARGET',
    `Target "${targetId}" is not in the config. Known targets: ${knownList}`,
    { targetId, known },
  )
}
