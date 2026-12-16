import { HubError } from '../errors'
import type { PathEnvironment } from '../paths'
import { linuxAdapter } from './linux'
import { macosAdapter } from './macos'
import { windowsAdapter } from './windows'

export interface OsAdapter {
  name: string
  // Passed to fs.symlink: 'junction' needs no admin rights on Windows.
  linkType: 'junction' | 'dir'
  getConfigDir(environment: PathEnvironment): string
  openUrl(url: string): void
  isSamePath(first: string, second: string): boolean
}

export function getOsAdapter(platform: NodeJS.Platform = process.platform): OsAdapter {
  switch (platform) {
    case 'win32':
      return windowsAdapter
    case 'darwin':
      return macosAdapter
    case 'linux':
      return linuxAdapter
    default:
      throw new HubError('OS_UNSUPPORTED', `Unsupported operating system: ${platform}`, {
        platform,
      })
  }
}
