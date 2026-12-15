import { HubError } from '../../platform/errors'
import type { SearchProviderId } from './search-provider'

export function searchUnavailable(provider: SearchProviderId, reason: string): HubError {
  return new HubError(
    'SEARCH_UNAVAILABLE',
    `Skill search via ${provider} failed: ${reason}. A skill can still be added by its address: agents-hub add github:<owner>/<repo>`,
    { provider, reason },
  )
}
