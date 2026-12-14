import { copyFile, mkdir, readdir, rm } from 'node:fs/promises'
import { dirname, join, relative } from 'node:path'
import { ignoreMissing } from '../../platform/ignore-missing'

export const BACKUPS_DIR = join('.hub', 'backups')

// Counted in runs, not days: the only backup of an original file must not expire by age.
export const KEPT_BACKUP_RUNS = 10

// Colons are not allowed in Windows file names.
export function getBackupRunName(date: Date): string {
  return date.toISOString().slice(0, 19).replaceAll(':', '-')
}

// Copies instead of moving: a copy works across drives, and a failed copy leaves the original untouched.
export async function backupFile(
  path: string,
  home: string,
  targetBackupDir: string,
): Promise<string> {
  const backupPath = join(targetBackupDir, relative(home, path))

  await mkdir(dirname(backupPath), { recursive: true })
  await copyFile(path, backupPath)

  return backupPath
}

export async function removeOldBackups(backupsDir: string, keepRuns: number): Promise<string[]> {
  const entries = await readdir(backupsDir, { withFileTypes: true }).catch(ignoreMissing)
  if (entries === undefined) {
    return []
  }

  // Run names are ISO timestamps, so sorting by name sorts by time.
  const runNames = entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort()
  const oldRunCount = Math.max(0, runNames.length - keepRuns)
  const oldRunNames = runNames.slice(0, oldRunCount)

  for (const runName of oldRunNames) {
    await rm(join(backupsDir, runName), { recursive: true })
  }

  return oldRunNames
}
