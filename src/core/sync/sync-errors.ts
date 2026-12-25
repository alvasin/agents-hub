import { HubError } from '../../platform/errors'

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
