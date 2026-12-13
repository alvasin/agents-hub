import type { Logger } from '../platform/log/logger'
import type { OsAdapter } from '../platform/os/os-adapter'
import type { PathEnvironment } from '../platform/paths'

// Everything the core needs from the outside world. The CLI builds it once per command.
export interface HubContext {
  hubDir: string
  environment: PathEnvironment
  os: OsAdapter
  logger: Logger
}
