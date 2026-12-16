import { posix } from 'node:path'
import { openUrl } from './open-url'
import type { OsAdapter } from './os-adapter'
import { getUnixConfigDir } from './unix-config-dir'

export const macosAdapter: OsAdapter = {
  name: 'macos',
  openUrl: (url) => openUrl('open', url),
  linkType: 'dir',
  getConfigDir: getUnixConfigDir,
  // The default APFS volume is case-insensitive.
  isSamePath: (first, second) => {
    const normalizedFirst = posix.resolve(first).toLowerCase()
    const normalizedSecond = posix.resolve(second).toLowerCase()

    return normalizedFirst === normalizedSecond
  },
}
