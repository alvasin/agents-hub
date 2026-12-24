import { join } from 'node:path'
import { withLock } from '../../platform/lock'
import type { HubContext } from '../context'

export const SYNC_LOCK_FILE = join('.hub', 'sync.lock')

// A command of the user waits for a sync that a hook or the watcher has just started.
const USER_WAIT_MS = 5_000

// Reading the config and the manifest, planning and applying must all happen inside this lock,
// so two syncs never write the same manifest.
export function withSyncLock<T>(
  context: HubContext,
  action: () => Promise<T>,
  options: { isAutomatic?: boolean } = {},
): Promise<T> {
  const waitMs = options.isAutomatic === true ? 0 : USER_WAIT_MS

  return withLock(join(context.hubDir, SYNC_LOCK_FILE), context.logger, action, waitMs)
}
