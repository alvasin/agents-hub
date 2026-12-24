import { join } from 'node:path'
import { removeCopy } from '../../platform/links/link-directory'
import type { HubContext } from '../context'
import { BACKUPS_DIR, backupEntry, getBackupRunName } from './backup'
import { checkInsideHome } from './home-guard'

export interface BackupOwner {
  // The target id, or "hub" for the hub's own folders.
  id: string
  home: string
}

// Returns where the folder went. It is removed only after the copy is complete.
export async function moveToBackup(
  path: string,
  owner: BackupOwner,
  context: HubContext,
  now: Date,
): Promise<string> {
  const log = context.logger.child('sync')
  checkInsideHome(owner.id, owner.home, [{ path }])

  const backupDir = join(context.hubDir, BACKUPS_DIR, getBackupRunName(now), owner.id)
  const backupPath = await backupEntry(path, owner.home, backupDir)
  await removeCopy(path, log)
  log.info(`moved ${path} -> ${backupPath}`)

  return backupPath
}
