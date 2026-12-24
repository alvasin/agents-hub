import { type ChildProcess, fork } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { useTempDir } from '../testing/temp-dir'
import { createTestLogger } from '../testing/test-context'
import { withLock } from './lock'

const tempDir = useTempDir('lock')

// Far above any real PID on the CI machines.
const GONE_PID = 2_000_000_000

const WORKER_FILE = resolve(import.meta.dirname, '..', 'testing', 'lock-worker.ts')
const WORKER_COUNT = 6
const ROUND_COUNT = 40

const workers: ChildProcess[] = []

afterEach(() => {
  for (const worker of workers.splice(0)) {
    worker.kill()
  }
})

async function startWorkers(): Promise<void> {
  for (let index = 0; index < WORKER_COUNT; index += 1) {
    workers.push(fork(WORKER_FILE, { execArgv: ['--import', 'tsx'] }))
  }

  await Promise.all(workers.map((worker) => once(worker, 'message')))
}

function competeForLock(lockPath: string): Promise<string[]> {
  const answers = workers.map(async (worker) => {
    const [answer] = await once(worker, 'message')
    return String(answer)
  })
  for (const worker of workers) {
    worker.send(lockPath)
  }

  return Promise.all(answers)
}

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

  it('waits for a busy lock when asked to, but not longer', async () => {
    const lockPath = join(tempDir(), 'sync.lock')
    const { logger } = createTestLogger()
    writeFileSync(lockPath, String(process.pid))

    const tooShort = withLock(lockPath, logger, async () => 'done', 150)
    await expect(tooShort).rejects.toMatchObject({ code: 'LOCK_BUSY' })

    const longEnough = withLock(lockPath, logger, async () => 'done', 4_000)
    setTimeout(() => rmSync(lockPath), 300)
    expect(await longEnough).toBe('done')
  })

  it('takes over a lock left by a process that is gone', async () => {
    const lockPath = join(tempDir(), 'sync.lock')
    writeFileSync(lockPath, String(GONE_PID))
    const testLogger = createTestLogger()

    const result = await withLock(lockPath, testLogger.logger, async () => 'done')

    expect(result).toBe('done')
    expect(testLogger.messages('warn')).toHaveLength(1)
  })

  it('lets only one of several processes take over a stale lock', async () => {
    await startWorkers()

    for (let round = 0; round < ROUND_COUNT; round += 1) {
      const lockPath = join(tempDir(), `${round}.lock`)
      writeFileSync(lockPath, String(GONE_PID))

      const answers = await competeForLock(lockPath)

      const unexpected = answers.filter((answer) => answer !== 'owner' && answer !== 'LOCK_BUSY')
      expect(unexpected).toEqual([])
      expect(answers).toContain('owner')
    }

    expect(readdirSync(tempDir())).toEqual([])
  }, 30_000)

  it('recovers when a process died while taking over a stale lock', async () => {
    const lockPath = join(tempDir(), 'sync.lock')
    writeFileSync(lockPath, String(GONE_PID))
    writeFileSync(`${lockPath}.takeover`, String(GONE_PID))

    const result = await withLock(lockPath, createTestLogger().logger, async () => 'done')

    expect(result).toBe('done')
    expect(readdirSync(tempDir())).toEqual([])
  })

  it('does not take a new lock whose owner has not written its PID yet', async () => {
    const lockPath = join(tempDir(), 'sync.lock')
    writeFileSync(lockPath, '')

    const attempt = withLock(lockPath, createTestLogger().logger, async () => 'done')

    await expect(attempt).rejects.toMatchObject({ code: 'LOCK_BUSY' })
    expect(existsSync(lockPath)).toBe(true)
  })

  it('takes over an old lock without a PID', async () => {
    const lockPath = join(tempDir(), 'sync.lock')
    writeFileSync(lockPath, '')
    const hourAgo = new Date(Date.now() - 60 * 60 * 1000)
    utimesSync(lockPath, hourAgo, hourAgo)

    const result = await withLock(lockPath, createTestLogger().logger, async () => 'done')

    expect(result).toBe('done')
  })
})
