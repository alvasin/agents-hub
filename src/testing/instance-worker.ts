import { claimInstance, type InstanceAddress } from '../platform/instance/single-instance'
import { createTestLogger } from './test-context'

// Started by single-instance.test.ts as a separate process: claims the place once, reports the
// result and, as an owner, stays until it is killed.
process.once('message', async (address: InstanceAddress) => {
  try {
    const instance = await claimInstance(address, createTestLogger().logger)
    process.send?.(instance === undefined ? 'taken' : 'owner')
  } catch (error) {
    process.send?.(String(error))
  }
})
process.send?.('ready')
