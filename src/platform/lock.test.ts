import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { useTempDir } from '../testing/temp-dir'
import { createTestLogger } from '../testing/test-context'
import { withLock } from './lock'

const tempDir = useTempDir('lock')

// Far above any real PID on the CI machines.
const GONE_PID = 2_000_000_000

describe('withLock', () => {
  it('releases the lock after the action, even when it fails', async () => {
    const lockPath = join(tempDir(), 'sync.lock')
    const { logger } = createTestLogger()

    const result = await withLock(lockPath, logger, async () => 'done')
    expect(result).toBe('done')
    expect(existsSync(lockPath)).toBe(false)

    const failing = withLock(lockPath, logger, async () => {
      throw new Error('boom')
    })
    await expect(failing).rejects.toThrow('boom')
    expect(existsSync(lockPath)).toBe(false)
  })

  it('refuses while another running process holds the lock', async () => {
    const lockPath = join(tempDir(), 'sync.lock')
    writeFileSync(lockPath, String(process.pid))

    const attempt = withLock(lockPath, createTestLogger().logger, async () => 'done')

    await expect(attempt).rejects.toMatchObject({
      code: 'LOCK_BUSY',
      details: { ownerPid: process.pid },
    })
    expect(existsSync(lockPath)).toBe(true)
  })

  it('takes over a lock left by a process that is gone', async () => {
    const lockPath = join(tempDir(), 'sync.lock')
    writeFileSync(lockPath, String(GONE_PID))
    const testLogger = createTestLogger()

    const result = await withLock(lockPath, testLogger.logger, async () => 'done')

    expect(result).toBe('done')
    expect(testLogger.messages('warn')).toHaveLength(1)
  })
})
