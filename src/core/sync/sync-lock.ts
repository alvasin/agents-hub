import { join } from 'node:path'
import { withLock } from '../../platform/lock'
import type { HubContext } from '../context'

export const SYNC_LOCK_FILE = join('.hub', 'sync.lock')

// Reading the manifest, planning and applying must all happen inside this lock,
// so two syncs never write the same manifest.
export function withSyncLock<T>(context: HubContext, action: () => Promise<T>): Promise<T> {
  return withLock(join(context.hubDir, SYNC_LOCK_FILE), context.logger, action)
}
