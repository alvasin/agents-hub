import { HubError } from '../../platform/errors'
import { loadHubConfig } from '../config/load-config'
import type { HubContext } from '../context'
import { findHubDir, HUB_DIR_ENV } from '../hub-location'
import { type HookResult, hasGitRepository, installSyncHooks } from '../init/git-hooks'
import { loadMachineSettings, type SettingsLookup, saveMachineSettings } from '../machine-settings'
import { getAutostartVariables } from './autostart-variables'
import { getAutostart } from './read-autosync-status'
import { removeSessionHooks } from './remove-session-hooks'
import type { ToolCommand } from './run-sync-process'

export type AutosyncStep = 'choice' | 'autostart' | 'git-hooks' | 'session-hooks'

export interface StepFailure {
  step: AutosyncStep
  message: string
}

export interface AutosyncTurnedOn {
  autostart: 'installed' | 'unsupported' | 'failed'
  gitHooks: HookResult[]
  failures: StepFailure[]
}

export interface AutosyncTurnedOff {
  // Settings files of agents the session hook was removed from.
  removedHooks: string[]
  // Without a hub nobody knows which agents have the hook.
  isHubMissing: boolean
  failures: StepFailure[]
}

// The choice stays on even when a later step fails: whatever was set up still syncs.
export async function turnAutosyncOn(
  context: HubContext,
  tool: ToolCommand,
): Promise<AutosyncTurnedOn> {
  // With a broken config every background sync would fail, so nothing is changed yet.
  await loadHubConfig(context)
  await saveChoice(true, context)

  let gitHooks: HookResult[] = []
  const hookFailures = await tryStep('git-hooks', async () => {
    if (await hasGitRepository(context.hubDir)) {
      gitHooks = await installSyncHooks(context.hubDir)
    }
  })

  const autostart = getAutostart(context)
  if (autostart === undefined) {
    return { autostart: 'unsupported', gitHooks, failures: hookFailures }
  }

  const autostartFailures = await tryStep('autostart', async () => {
    checkToolStays(tool)
    await checkHubIsSaved(context)
    await autostart.install({
      program: tool.program,
      args: [...tool.args, 'watch'],
      env: getAutostartVariables(context),
    })
  })

  return {
    autostart: autostartFailures.length === 0 ? 'installed' : 'failed',
    gitHooks,
    failures: [...hookFailures, ...autostartFailures],
  }
}

// Works without a hub too: then only the choice and the autostart are left to change.
export async function turnAutosyncOff(
  lookup: SettingsLookup,
  hub: HubContext | undefined,
): Promise<AutosyncTurnedOff> {
  const failures = await stopAutosync(lookup)
  if (hub === undefined) {
    return { removedHooks: [], isHubMissing: true, failures }
  }

  let removedHooks: string[] = []
  let isHubMissing = false
  const hookFailures = await tryStep('session-hooks', async () => {
    const removal = await removeSessionHooks(hub)
    removedHooks = removal.removed
    isHubMissing = removal.isHubMissing
    if (removal.errors.length > 0) {
      throw new Error(removal.errors.join('; '))
    }
  })

  return { removedHooks, isHubMissing, failures: [...failures, ...hookFailures] }
}

// Nothing starts a sync after this. The choice goes first: a running watcher sees it and stops by
// itself. Takes no sync lock, so eject can call it while holding the lock.
export async function stopAutosync(lookup: SettingsLookup): Promise<StepFailure[]> {
  return [
    ...(await tryStep('choice', () => saveChoice(false, lookup))),
    ...(await tryStep('autostart', async () => getAutostart(lookup)?.remove())),
  ]
}

async function saveChoice(isAutosyncOn: boolean, lookup: SettingsLookup): Promise<void> {
  const settings = await loadMachineSettings(lookup)
  await saveMachineSettings({ ...settings, isAutosyncOn }, lookup)
}

// npx and pnpm dlx run the tool from a cache that is cleaned later.
function checkToolStays(tool: ToolCommand): void {
  const isTemporary = tool.args.some((arg) => /[\\/](_npx|dlx(-[^\\/]*)?)[\\/]/.test(arg))
  if (isTemporary) {
    throw new HubError(
      'TOOL_NOT_INSTALLED',
      'The background sync needs an installed agents-hub, this one runs from a temporary folder. Run "npm install -g @alvasin/agents-hub", then "agents-hub settings autosync on".',
    )
  }
}

// The system starts the watcher without --hub and without the variables of this terminal.
async function checkHubIsSaved({ hubDir, environment, os }: HubContext): Promise<void> {
  const env = { ...environment.env, [HUB_DIR_ENV]: undefined }
  const savedHubDir = await findHubDir({
    cwd: hubDir,
    environment: { ...environment, env },
    os,
  }).catch(() => undefined)

  const isSaved = savedHubDir !== undefined && os.isSamePath(savedHubDir, hubDir)
  if (!isSaved) {
    throw new HubError(
      'HUB_NOT_SAVED',
      `The background sync uses the saved hub folder (${savedHubDir ?? 'none yet'}), not ${hubDir}. Run "agents-hub init" in ${hubDir} to save it, then turn autosync on again.`,
      { hubDir, savedHubDir },
    )
  }
}

async function tryStep(step: AutosyncStep, action: () => Promise<void>): Promise<StepFailure[]> {
  try {
    await action()
    return []
  } catch (error) {
    return [{ step, message: error instanceof Error ? error.message : String(error) }]
  }
}
