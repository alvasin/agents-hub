import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { HubError } from './errors'
import { ignoreMissing } from './ignore-missing'
import type { Logger } from './log/logger'

type LockState =
  { kind: 'free' } | { kind: 'held'; ownerPid?: number } | { kind: 'stale'; ownerPid?: number }

// A new lock is empty until its owner writes the PID. One that stays empty was left by a crash.
const PID_WRITE_TIME_MS = 10_000

const BUSY_RETRY_DELAY_MS = 100

const DENIED_RETRY_COUNT = 10
const DENIED_RETRY_DELAY_MS = 20

// Runs the action while holding a lock file with our PID. The lock is always released,
// and a lock left by a process that no longer runs is taken over. With waitMs a busy lock is
// tried again for that long before it becomes an error.
export async function withLock<T>(
  lockPath: string,
  logger: Logger,
  action: () => Promise<T>,
  waitMs = 0,
): Promise<T> {
  await waitForLock(lockPath, logger, waitMs)

  try {
    return await action()
  } finally {
    await removeLock(lockPath)
  }
}

async function waitForLock(lockPath: string, logger: Logger, waitMs: number): Promise<void> {
  const deadline = performance.now() + waitMs

  while (true) {
    try {
      await acquireLock(lockPath, logger)
      return
    } catch (error) {
      const isBusy = error instanceof HubError && error.code === 'LOCK_BUSY'
      if (!isBusy || performance.now() >= deadline) {
        throw error
      }
    }

    await delay(BUSY_RETRY_DELAY_MS)
  }
}

async function acquireLock(lockPath: string, logger: Logger): Promise<void> {
  await mkdir(dirname(lockPath), { recursive: true })

  if (await tryCreateLock(lockPath)) {
    return
  }

  const state = await readLockState(lockPath)
  if (state.kind === 'held') {
    throw lockBusy(lockPath, state.ownerPid)
  }

  if (state.kind === 'stale') {
    await removeStaleLock(lockPath, logger)
  }

  // Another process may have created the lock in the meantime.
  if (!(await tryCreateLock(lockPath))) {
    throw await describeBusyLock(lockPath)
  }
}

// Removing is guarded by a lock of its own: otherwise two processes that both saw the stale
// lock could remove each other's new one. The guard recovers from a crash the same way.
async function removeStaleLock(lockPath: string, logger: Logger): Promise<void> {
  await withLock(`${lockPath}.takeover`, logger, async () => {
    const state = await readLockState(lockPath)
    if (state.kind !== 'stale') {
      return
    }

    logger.warn(
      `taking over stale lock ${lockPath} (process ${state.ownerPid ?? 'unknown'} is gone)`,
    )
    await removeLock(lockPath)
  })
}

async function tryCreateLock(lockPath: string): Promise<boolean> {
  try {
    await retryWhenDenied(() => writeFile(lockPath, String(process.pid), { flag: 'wx' }))
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      return false
    }

    throw error
  }
}

async function removeLock(lockPath: string): Promise<void> {
  await retryWhenDenied(() => rm(lockPath, { force: true }))
}

async function readLockState(lockPath: string): Promise<LockState> {
  const text = await retryWhenDenied(() => readFile(lockPath, 'utf8').catch(ignoreMissing))
  if (text === undefined) {
    return { kind: 'free' }
  }

  const ownerPid = Number.parseInt(text, 10)
  if (Number.isNaN(ownerPid)) {
    return readLockStateWithoutPid(lockPath)
  }

  return { kind: isProcessRunning(ownerPid) ? 'held' : 'stale', ownerPid }
}

async function readLockStateWithoutPid(lockPath: string): Promise<LockState> {
  const stats = await retryWhenDenied(() => stat(lockPath).catch(ignoreMissing))
  if (stats === undefined) {
    return { kind: 'free' }
  }

  const isBeingWritten = Date.now() - stats.mtimeMs < PID_WRITE_TIME_MS

  return { kind: isBeingWritten ? 'held' : 'stale' }
}

// Windows denies access for a moment to a file that another process is deleting.
async function retryWhenDenied<T>(action: () => Promise<T>): Promise<T> {
  for (let attempt = 0; attempt < DENIED_RETRY_COUNT; attempt += 1) {
    try {
      return await action()
    } catch (error) {
      const { code } = error as NodeJS.ErrnoException
      const isDenied = code === 'EPERM' || code === 'EACCES' || code === 'EBUSY'
      if (!isDenied) {
        throw error
      }

      await delay(DENIED_RETRY_DELAY_MS)
    }
  }

  return action()
}

async function describeBusyLock(lockPath: string): Promise<HubError> {
  const state = await readLockState(lockPath)
  const ownerPid = state.kind === 'free' ? undefined : state.ownerPid

  return lockBusy(lockPath, ownerPid)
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
