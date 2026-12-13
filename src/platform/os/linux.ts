import { posix } from 'node:path'
import type { OsAdapter } from './os-adapter'
import { getUnixConfigDir } from './unix-config-dir'

export const linuxAdapter: OsAdapter = {
  name: 'linux',
  linkType: 'dir',
  getConfigDir: getUnixConfigDir,
  isSamePath: (first, second) => posix.resolve(first) === posix.resolve(second),
}
