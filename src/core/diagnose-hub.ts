import { HubError } from '../platform/errors'
import type { HubContext } from './context'
import { readManifest } from './sync/manifest'
import { SKILL_BUILT_INTO_AGENT, syncHub, type TargetOutcome } from './sync/sync-hub'

export type DiagnosticLevel = 'ok' | 'warn' | 'error'

export interface Diagnostic {
  level: DiagnosticLevel
  // Stable for --json.
  code: string
  message: string
  targetId?: string
}

// Reads only: a dry run shows what sync would do, the manifest shows what it did before.
export async function diagnoseHub(context: HubContext, now: Date): Promise<Diagnostic[]> {
  let outcomes: TargetOutcome[]
  try {
    outcomes = await syncHub(context, { dryRun: true, targetIds: [], now })
  } catch (error) {
    if (error instanceof HubError) {
      return [{ level: 'error', code: error.code, message: error.message }]
    }

    throw error
  }

  const diagnostics: Diagnostic[] = [
    { level: 'ok', code: 'CONFIG_OK', message: `config read, ${outcomes.length} targets` },
  ]

  for (const outcome of outcomes) {
    diagnostics.push(...diagnoseOutcome(outcome))
  }

  diagnostics.push(...(await diagnoseManifest(context)))

  return diagnostics
}

function diagnoseOutcome(outcome: TargetOutcome): Diagnostic[] {
  if (outcome.kind === 'home-missing') {
    return [
      {
        level: 'warn',
        code: 'TARGET_HOME_MISSING',
        message: `${outcome.home} does not exist: the agent is not installed or its home is elsewhere (set "home" in agents-hub.local.yaml)`,
        targetId: outcome.targetId,
      },
    ]
  }

  const { targetId, home, operations } = outcome.plan
  const diagnostics: Diagnostic[] = outcome.notices.map((notice) => ({
    // Leaving a skill to the agent that ships it is by design, not a problem.
    level: notice.code === SKILL_BUILT_INTO_AGENT ? 'ok' : 'warn',
    code: notice.code,
    message: notice.message,
    targetId,
  }))

  for (const operation of operations) {
    if (operation.op === 'skip') {
      diagnostics.push({
        level: 'warn',
        code: 'ENTRY_CONFLICT',
        message: `${operation.path} is left as is (${operation.reason})`,
        targetId,
      })
    }
  }

  // Only changes on disk count: a forgotten manifest entry needs no attention.
  const pendingOps = new Set(['create', 'update', 'remove'])
  const pendingCount = operations.filter((operation) => pendingOps.has(operation.op)).length
  if (pendingCount > 0) {
    diagnostics.push({
      level: 'warn',
      code: 'TARGET_OUT_OF_SYNC',
      message: `${pendingCount} changes waiting, run "agents-hub sync"`,
      targetId,
    })
  }

  if (diagnostics.length === 0) {
    diagnostics.push({ level: 'ok', code: 'TARGET_OK', message: `connected to ${home}`, targetId })
  }

  return diagnostics
}

async function diagnoseManifest(context: HubContext): Promise<Diagnostic[]> {
  const manifest = await readManifest(context.hubDir)
  const diagnostics: Diagnostic[] = []

  for (const [targetId, target] of Object.entries(manifest.targets)) {
    for (const entry of target.entries) {
      if (entry.kind === 'copy') {
        diagnostics.push({
          level: 'warn',
          code: 'LINK_FELL_BACK_TO_COPY',
          message: `${entry.path} is a copy, not a link: edits in the hub reach it only after sync. A link fails when the hub and the home are on different file systems or a network drive; the reason is in the sync log`,
          targetId,
        })
      }
    }

    for (const previous of target.previous ?? []) {
      diagnostics.push({
        level: 'warn',
        code: 'TARGET_PREVIOUS_HOME',
        message: `${previous.entries.length} entries are left in the previous home ${previous.home}`,
        targetId,
      })
    }
  }

  return diagnostics
}
