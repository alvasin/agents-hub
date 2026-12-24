import { posix } from 'node:path'
import { openUrl } from './open-url'
import type { OsAdapter } from './os-adapter'
import { getUnixConfigDir, getUnixInstanceAddress } from './unix-config-dir'

export const linuxAdapter: OsAdapter = {
  name: 'linux',
  openUrl: (url) => openUrl('xdg-open', url),
  linkType: 'dir',
  getConfigDir: getUnixConfigDir,
  getInstanceAddress: getUnixInstanceAddress,
  isSamePath: (first, second) => posix.resolve(first) === posix.resolve(second),
}
