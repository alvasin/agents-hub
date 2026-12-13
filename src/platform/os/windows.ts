import { join, win32 } from 'node:path'
import type { OsAdapter } from './os-adapter'

export const windowsAdapter: OsAdapter = {
  name: 'windows',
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
