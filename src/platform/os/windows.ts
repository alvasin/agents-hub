import { join, win32 } from 'node:path'
import { hashText } from '../hash'
import { createWindowsAutostart } from './autostart/windows-autostart'
import { openUrl } from './open-url'
import type { OsAdapter } from './os-adapter'
import { findWindowsProgram } from './program/windows-program'

export const windowsAdapter: OsAdapter = {
  name: 'windows',
  findProgram: findWindowsProgram,
  // Junction instead of a directory symlink: symlinks need admin rights or Developer Mode,
  // junctions do not. Its limits (folders only, absolute local paths) fit hub links.
  openUrl: (url) => openUrl('explorer', url),
  linkType: 'junction',
  getConfigDir: (environment) => {
    const appData = environment.env.APPDATA ?? join(environment.homeDir, 'AppData', 'Roaming')

    return join(appData, 'agents-hub')
  },
  getInstanceAddress: (configDir) => ({
    path: `\\\\.\\pipe\\${getNameForConfigDir(configDir)}`,
    isFile: false,
  }),
  isSamePath: (first, second) => {
    const normalizedFirst = win32.resolve(first).toLowerCase()
    const normalizedSecond = win32.resolve(second).toLowerCase()

    return normalizedFirst === normalizedSecond
  },
  getAutostart: (configDir) => createWindowsAutostart(getNameForConfigDir(configDir)),
}

// Pipes and tasks share one flat namespace of the whole computer, hence the hash of the folder.
function getNameForConfigDir(configDir: string): string {
  const id = hashText(win32.resolve(configDir).toLowerCase())

  return `agents-hub-${id.slice(0, 32)}`
}
