import { rm, writeFile } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { HubError } from '../platform/errors'
import { withLock } from '../platform/lock'
import { createTestLogger } from './test-context'

// Long enough for a second owner to come in while the first one is still inside.
const HOLD_TIME_MS = 30

// Started by lock.test.ts as a separate process. Every message is a lock to compete for.
process.on('message', async (lockPath: string) => {
  process.send?.(await competeForLock(lockPath))
})
process.send?.('ready')

async function competeForLock(lockPath: string): Promise<string> {
  try {
    return await withLock(lockPath, createTestLogger().logger, () =>
      workAlone(`${lockPath}.inside`),
    )
  } catch (error) {
    return error instanceof HubError ? error.code : String(error)
  }
}

async function workAlone(markerPath: string): Promise<string> {
  try {
    await writeFile(markerPath, '', { flag: 'wx' })
  } catch {
    return 'second-owner'
  }

  await delay(HOLD_TIME_MS)
  await rm(markerPath)

  return 'owner'
}
