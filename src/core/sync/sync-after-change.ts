import { type HubError, toExpectedError } from '../../platform/errors'
import type { HubContext } from '../context'
import { type SyncResult, syncHub, type TargetOutcome } from './sync-hub'

export type SyncAfterChange =
  ({ kind: 'synced' } & SyncResult) | { kind: 'failed'; error: HubError }

// For a command that has already changed the hub. The change stays, so a failure is returned
// next to it, and the next sync finishes the work. Takes the sync lock anew.
export async function syncAfterChange(context: HubContext, now: Date): Promise<SyncAfterChange> {
  try {
    const result = await syncHub(context, { dryRun: false, targetIds: [], now })

    return { kind: 'synced', ...result }
  } catch (error) {
    return { kind: 'failed', error: toExpectedError(error) }
  }
}

// Also true when only a part failed: one source, one agent, or one file of an agent.
export function hasFailedSync(sync: SyncAfterChange): boolean {
  return sync.kind === 'failed' || hasFailures(sync)
}

export function hasFailures({ targets, unavailableSources }: SyncResult): boolean {
  return unavailableSources.length > 0 || hasFailedTargets(targets)
}

export function hasFailedTargets(targets: TargetOutcome[]): boolean {
  return targets.some(hasFailedTarget)
}

function hasFailedTarget(target: TargetOutcome): boolean {
  switch (target.kind) {
    case 'failed':
      return true
    case 'applied':
      return target.result.failures.length > 0
    case 'planned':
    case 'home-missing':
      return false
  }
}
