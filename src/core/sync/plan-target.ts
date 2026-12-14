import type { DesiredEntry } from '../../adapters/agent-adapter'
import type { HubContext } from '../context'
import { collectEntries } from './collect-entries'
import { classifyEntry } from './entry-state'
import { checkInsideHome } from './home-guard'
import type { Manifest, ManifestEntry, ManifestTarget } from './manifest'
import { type Operation, toOperation } from './operation'

export interface TargetPlan {
  targetId: string
  home: string
  operations: Operation[]
  // Entries from a previous home. They are left alone: the user moved the agent on purpose.
  leftBehind?: ManifestTarget
}

export async function planTarget(
  targetId: string,
  home: string,
  desired: DesiredEntry[],
  manifest: Manifest,
  context: HubContext,
): Promise<TargetPlan> {
  const log = context.logger.child('sync')
  const { isSamePath } = context.os

  checkInsideHome(targetId, home, desired)

  const previous = manifest.targets[targetId]
  const hasHomeChanged = previous !== undefined && !isSamePath(previous.home, home)
  if (hasHomeChanged) {
    log.warn(
      `target "${targetId}" moved from ${previous.home} to ${home}, old entries are left as is`,
    )
  }

  let recorded: ManifestEntry[] = []
  if (previous !== undefined && !hasHomeChanged) {
    recorded = previous.entries
  }

  // A manifest edited by hand must not make the hub remove something outside the home.
  checkInsideHome(targetId, home, recorded)

  const inputs = await collectEntries(desired, recorded, isSamePath)
  const operations = inputs.map((input) => {
    const state = classifyEntry(input, isSamePath)
    log.debug(`${input.path}: ${state.group} ${state.kind}`)

    return toOperation(state)
  })

  const plan: TargetPlan = { targetId, home, operations }
  if (hasHomeChanged) {
    plan.leftBehind = previous
  }

  return plan
}
