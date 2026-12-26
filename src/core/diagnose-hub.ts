import { HubError } from '../platform/errors'
import { readAutosyncStatus } from './autosync/read-autosync-status'
import { type HubConfig, loadHubConfig } from './config/load-config'
import type { HubContext } from './context'
import { loadMachineSettings } from './machine-settings'
import { readManifest } from './state/manifest'
import { SKILL_BUILT_INTO_AGENT } from './sync/prepare-targets'
import { type SyncResult, syncHub, type TargetOutcome } from './sync/sync-hub'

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
  let result: SyncResult
  try {
    result = await syncHub(context, { dryRun: true, targetIds: [], now })
  } catch (error) {
    if (error instanceof HubError) {
      return [{ level: 'error', code: error.code, message: error.message }]
    }

    throw error
  }

  const { targets, unavailableSources } = result
  const diagnostics: Diagnostic[] = [
    { level: 'ok', code: 'CONFIG_OK', message: `config read, ${targets.length} targets` },
  ]

  for (const { error } of unavailableSources) {
    diagnostics.push({ level: 'error', code: error.code, message: error.message })
  }
  for (const outcome of targets) {
    diagnostics.push(...diagnoseOutcome(outcome))
  }

  diagnostics.push(...(await diagnoseManifest(context)))
  diagnostics.push(...(await diagnoseAutosync(context)))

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

  if (outcome.kind === 'failed') {
    const { targetId, error } = outcome
    return [{ level: 'error', code: error.code, message: error.message, targetId }]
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
        message: `${describePlace(operation)} is left as is (${operation.reason})`,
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

function describePlace({ path, server }: { path: string; server?: string }): string {
  if (server === undefined) {
    return path
  }

  return `MCP server "${server}" in ${path}`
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

// Nothing to report until the user chooses: without a choice nothing runs in the background.
async function diagnoseAutosync(context: HubContext): Promise<Diagnostic[]> {
  const { isAutosyncOn } = await loadMachineSettings(context)
  if (isAutosyncOn === undefined) {
    return []
  }

  const config = await loadHubConfig(context)
  const diagnostics: Diagnostic[] = []

  // True is also the default, so only false is known to be written in the config.
  if (!config.sync.auto) {
    diagnostics.push({
      level: 'warn',
      code: 'SYNC_AUTO_UNUSED',
      message:
        'sync.auto: false in agents-hub.yaml has no effect here, this computer has its own autosync setting. Remove it, unless another computer without that setting relies on it',
    })
  }

  if (isAutosyncOn) {
    diagnostics.push(...(await diagnoseWatcher(context, config)))
  }

  return diagnostics
}

async function diagnoseWatcher(context: HubContext, config: HubConfig): Promise<Diagnostic[]> {
  const { autostart, watcher } = await readAutosyncStatus(context, config)

  if (autostart === 'missing') {
    return [
      {
        level: 'warn',
        code: 'AUTOSYNC_AUTOSTART_MISSING',
        message:
          'autosync is on, but it is not set to start with the system. Run "agents-hub settings autosync on" again',
      },
    ]
  }

  // Without autostart support only hooks sync, and a stopped watcher is normal.
  if (watcher === 'stopped' && autostart !== 'unsupported') {
    return [
      {
        level: 'warn',
        code: 'AUTOSYNC_WATCHER_STOPPED',
        message:
          'autosync is on, but its background process is not running. The system starts it again within a few minutes; if it does not, run "agents-hub settings autosync on" again',
      },
    ]
  }

  return []
}
