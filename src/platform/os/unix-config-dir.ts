import { join } from 'node:path'
import type { InstanceAddress } from '../instance/single-instance'
import type { PathEnvironment } from '../paths'

export function getUnixConfigDir(environment: PathEnvironment): string {
  const configHome = environment.env.XDG_CONFIG_HOME ?? join(environment.homeDir, '.config')

  return join(configHome, 'agents-hub')
}

// The name is short on purpose: macOS allows about 100 characters for the whole path.
export function getUnixInstanceAddress(configDir: string): InstanceAddress {
  return { path: join(configDir, 'watch.sock'), isFile: true }
}
