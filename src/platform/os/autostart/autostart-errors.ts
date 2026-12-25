import { HubError } from '../../errors'

export function autostartFailed(action: string, reason: string): HubError {
  return new HubError('AUTOSTART_FAILED', `Could not ${action}: ${reason}`, { reason })
}
