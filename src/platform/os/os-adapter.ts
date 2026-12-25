import { HubError } from '../errors'
import type { InstanceAddress } from '../instance/single-instance'
import type { PathEnvironment } from '../paths'
import type { Autostart } from './autostart/autostart'
import { linuxAdapter } from './linux'
import { macosAdapter } from './macos'
import { windowsAdapter } from './windows'

export interface OsAdapter {
  name: string
  // Passed to fs.symlink: 'junction' needs no admin rights on Windows.
  linkType: 'junction' | 'dir'
  getConfigDir(environment: PathEnvironment): string
  openUrl(url: string): void
  // Where a single running copy of the tool makes itself known, one per config folder.
  getInstanceAddress(configDir: string): InstanceAddress
  isSamePath(first: string, second: string): boolean
  // One per config folder, like the running copy. Undefined where it is not supported.
  getAutostart?(configDir: string): Autostart | undefined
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
