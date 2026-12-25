import { type ChildProcess, fork } from 'node:child_process'
import { once } from 'node:events'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { useTempDir } from '../../testing/temp-dir'
import { createTestLogger } from '../../testing/test-context'
import { getOsAdapter } from '../os/os-adapter'
import { claimInstance, isInstanceRunning } from './single-instance'

const tempDir = useTempDir('one')

const WORKER_FILE = resolve(import.meta.dirname, '..', '..', 'testing', 'instance-worker.ts')
const WORKER_COUNT = 10
const ROUND_COUNT = 3

const workers: ChildProcess[] = []

afterEach(killWorkers)

describe('claimInstance', () => {
  it('has one owner among processes started together, also after the owner was killed', async () => {
    for (let round = 0; round < ROUND_COUNT; round += 1) {
      const answers = await startTogether()

      expect(answers.filter((answer) => answer === 'owner')).toHaveLength(1)
      expect(answers.filter((answer) => answer === 'taken')).toHaveLength(WORKER_COUNT - 1)

      // The next round finds what a killed owner leaves behind.
      await killWorkers()
    }
  }, 60_000)

  it('refuses while the owner runs and is free again after a release', async () => {
    const { logger } = createTestLogger()
    const address = getAddress()

    const first = await claimInstance(address, logger)
    expect(first).toBeDefined()
    expect(await claimInstance(address, logger)).toBeUndefined()

    await first?.release()
    const second = await claimInstance(address, logger)
    expect(second).toBeDefined()
    await second?.release()
  })
})

describe('isInstanceRunning', () => {
  it('sees a running copy and never takes its place', async () => {
    const { logger } = createTestLogger()
    const address = getAddress()

    expect(await isInstanceRunning(address)).toBe(false)

    const instance = await claimInstance(address, logger)
    expect(instance).toBeDefined()
    expect(await isInstanceRunning(address)).toBe(true)
    expect(await isInstanceRunning(address)).toBe(true)

    await instance?.release()
    expect(await isInstanceRunning(address)).toBe(false)
  })
})

function getAddress() {
  return getOsAdapter().getInstanceAddress(tempDir())
}

async function startTogether(): Promise<string[]> {
  for (let index = 0; index < WORKER_COUNT; index += 1) {
    workers.push(fork(WORKER_FILE, { execArgv: ['--import', 'tsx'] }))
  }
  await Promise.all(workers.map((worker) => once(worker, 'message')))

  const answers = workers.map(async (worker) => String((await once(worker, 'message'))[0]))
  for (const worker of workers) {
    worker.send(getAddress())
  }

  return Promise.all(answers)
}

async function killWorkers(): Promise<void> {
  // A refused worker has nothing left to do and may have exited already.
  const running = workers
    .splice(0)
    .filter((worker) => worker.exitCode === null && worker.signalCode === null)
  const exits = running.map((worker) => once(worker, 'exit'))
  for (const worker of running) {
    worker.kill('SIGKILL')
  }

  await Promise.all(exits)
}
