import { join } from 'node:path'
import type { PathEnvironment } from '../paths'

export function getUnixConfigDir(environment: PathEnvironment): string {
  const configHome = environment.env.XDG_CONFIG_HOME ?? join(environment.homeDir, '.config')

  return join(configHome, 'agents-hub')
}
