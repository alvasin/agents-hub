import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { HubError } from './errors'
import type { Logger } from './log/logger'

// Runs the action while holding a lock file with our PID. The lock is always released,
// and a lock left by a process that no longer runs is taken over.
export async function withLock<T>(
  lockPath: string,
  logger: Logger,
  action: () => Promise<T>,
): Promise<T> {
  await acquireLock(lockPath, logger)

  try {
    return await action()
  } finally {
    await rm(lockPath, { force: true })
  }
}

async function acquireLock(lockPath: string, logger: Logger): Promise<void> {
  await mkdir(dirname(lockPath), { recursive: true })

  if (await tryCreateLock(lockPath)) {
    return
  }

  const ownerPid = await readOwnerPid(lockPath)
  const isOwnerRunning = ownerPid !== undefined && isProcessRunning(ownerPid)
  if (isOwnerRunning) {
    throw lockBusy(lockPath, ownerPid)
  }

  logger.warn(`taking over stale lock ${lockPath} (process ${ownerPid ?? 'unknown'} is gone)`)
  await rm(lockPath, { force: true })

  // Another process may have taken the stale lock at the same moment.
  if (!(await tryCreateLock(lockPath))) {
    throw lockBusy(lockPath, await readOwnerPid(lockPath))
  }
}

async function tryCreateLock(lockPath: string): Promise<boolean> {
  try {
    await writeFile(lockPath, String(process.pid), { flag: 'wx' })
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      return false
    }

    throw error
  }
}

async function readOwnerPid(lockPath: string): Promise<number | undefined> {
  // The owner may release the lock while we read it; an empty result is treated as stale.
  const text = await readFile(lockPath, 'utf8').catch(() => '')
  const pid = Number.parseInt(text, 10)
  if (Number.isNaN(pid)) {
    return undefined
  }

  return pid
}

function isProcessRunning(pid: number): boolean {
  try {
    // Signal 0 only checks that the process exists.
    process.kill(pid, 0)
    return true
  } catch (error) {
    // EPERM: the process exists but belongs to another user.
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

function lockBusy(lockPath: string, ownerPid: number | undefined): HubError {
  return new HubError(
    'LOCK_BUSY',
    `Another agents-hub process (PID ${ownerPid ?? 'unknown'}) is working with this hub. Wait for it to finish.`,
    { lockPath, ownerPid },
  )
}
