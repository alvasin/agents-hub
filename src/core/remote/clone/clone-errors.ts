import { HubError } from '../../../platform/errors'
import { hideSecrets } from '../../secrets/find-secrets'

export function hubAlreadyConnected(hubDir: string): HubError {
  return new HubError(
    'HUB_ALREADY_CONNECTED',
    `This computer already uses the hub ${hubDir}. To replace it, run "agents-hub eject" first, then clone into another folder.`,
    { hubDir },
  )
}

export function cloneDirNotEmpty(dir: string): HubError {
  return new HubError(
    'CLONE_DIR_NOT_EMPTY',
    `Cannot clone into ${dir}: it is not an empty folder. Choose another one. If your hub is already there, run "agents-hub init <dir>" without --from.`,
    { dir },
  )
}

export function cloneFailed(reason: string): HubError {
  const safeReason = hideSecrets(reason)

  return new HubError(
    'REMOTE_UNAVAILABLE',
    `Cannot clone the repository: ${safeReason}\nCheck the address, the network and your sign-in ("gh auth login" or Git Credential Manager).`,
    { reason: safeReason },
  )
}

export function cloneNotAHub(url: string, reason: string): HubError {
  return new HubError('CLONE_NOT_A_HUB', `${url} is not a hub: ${reason}. The clone was removed.`, {
    url,
    reason,
  })
}

// Keeps the code and the details of the config error, but its file is gone with the clone.
export function cloneConfigUnusable(error: HubError): HubError {
  return new HubError(
    error.code,
    `The config of this hub does not work here, the clone was removed. If the hub was changed by a newer agents-hub, update it on this computer and try again.\n${error.message}`,
    error.details,
  )
}
