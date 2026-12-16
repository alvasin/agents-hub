import { join, win32 } from 'node:path'
import { openUrl } from './open-url'
import type { OsAdapter } from './os-adapter'

export const windowsAdapter: OsAdapter = {
  name: 'windows',
  // Junction instead of a directory symlink: symlinks need admin rights or Developer Mode,
  // junctions do not. Its limits (folders only, absolute local paths) fit hub links.
  openUrl: (url) => openUrl('explorer', url),
  linkType: 'junction',
  getConfigDir: (environment) => {
    const appData = environment.env.APPDATA ?? join(environment.homeDir, 'AppData', 'Roaming')

    return join(appData, 'agents-hub')
  },
  isSamePath: (first, second) => {
    const normalizedFirst = win32.resolve(first).toLowerCase()
    const normalizedSecond = win32.resolve(second).toLowerCase()

    return normalizedFirst === normalizedSecond
  },
}
