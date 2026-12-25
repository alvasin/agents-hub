import { posix } from 'node:path'
import { createLinuxAutostart, hasSystemd } from './autostart/linux-autostart'
import { openUrl } from './open-url'
import type { OsAdapter } from './os-adapter'
import { getUnixConfigDir, getUnixInstanceAddress } from './unix-config-dir'

export const linuxAdapter: OsAdapter = {
  name: 'linux',
  openUrl: (url) => openUrl('xdg-open', url),
  linkType: 'dir',
  getConfigDir: getUnixConfigDir,
  getInstanceAddress: getUnixInstanceAddress,
  getAutostart: (configDir) => (hasSystemd() ? createLinuxAutostart(configDir) : undefined),
  isSamePath: (first, second) => posix.resolve(first) === posix.resolve(second),
}
