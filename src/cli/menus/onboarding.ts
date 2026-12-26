import { getAutostart } from '../../core/autosync/read-autosync-status'
import { turnAutosyncOff, turnAutosyncOn } from '../../core/autosync/switch-autosync'
import { setBuiltinSkills } from '../../core/config/edit-config'
import { loadHubConfig } from '../../core/config/load-config'
import type { HubContext } from '../../core/context'
import { downloadHubSkills, importAgents } from '../../core/import/import-agents'
import type {
  ImportItem,
  KeptVersion,
  SkillVersion,
  VersionConflict,
} from '../../core/import/import-plan'
import { hasGitRepository } from '../../core/init/git-hooks'
import { createGitRepository } from '../../core/init/git-repository'
import { findInstalledAgents, hasHubConfig, initHub } from '../../core/init/init-hub'
import { loadMachineSettings } from '../../core/machine-settings'
import { cloneHub } from '../../core/remote/clone/clone-hub'
import { AGENTS_HUB_SKILL } from '../../core/skills/builtin-skills'
import { hasFailedTargets } from '../../core/sync/sync-after-change'
import { syncHub } from '../../core/sync/sync-hub'
import { HubError } from '../../platform/errors'
import { printTurnedOff, printTurnedOn } from '../output/autosync-output'
import {
  renderImportSummary,
  renderImportWarnings,
  renderSectionConflicts,
} from '../output/import-output'
import { renderPlanSummary, renderSync } from '../output/sync-output'
import type { CliIo } from '../runtime/cli-io'
import { createCliContext } from '../runtime/create-context'
import { showSummary, withSpinner } from '../runtime/feedback'
import type { GlobalOptions } from '../runtime/global-options'
import { getOwnCommand } from '../runtime/own-command'
import { reportError } from '../runtime/run-command'

export const DEFAULT_HUB_DIR = '~/agents-hub'

const BACKGROUND_SYNC_QUESTION =
  'Turn on autosync? It syncs after every change, runs in the background and starts with the system. Turn it off any time: agents-hub settings autosync off'
const HOOK_SYNC_QUESTION =
  'Turn on autosync? Only hooks of the agents and git will sync: background sync is not supported on this system yet. Turn it off any time: agents-hub settings autosync off'

export async function runOnboarding(io: CliIo, options: GlobalOptions): Promise<boolean> {
  io.prompts.note(
    [
      'Pick a hub folder and the agents it manages.',
      'Skills and instructions of these agents are put together for all of them.',
      'Review the plan; your agents change only after you apply it.',
    ],
    'Welcome to agents-hub',
  )

  const start = await selectStart(io)
  if (start === undefined) {
    return cancelSetup(io)
  }

  const folder = await io.prompts.text('Hub folder', { defaultValue: DEFAULT_HUB_DIR })
  if (folder === undefined) {
    return cancelSetup(io)
  }

  const context = await createCliContext({ ...options, hub: folder }, io)
  const { hubDir } = context

  if (start.kind === 'clone') {
    const isCloned = await cloneExisting(io, context, start.url, options)
    if (!isCloned) {
      return false
    }

    await initHub(context)
  } else if (await hasHubConfig(hubDir)) {
    io.stdout('Found an existing hub.')
    await initHub(context)
  } else {
    const agents = await selectAgents(io, context)
    if (agents === undefined) {
      return cancelSetup(io)
    }

    if ((await setupGit(io, hubDir)) === 'cancelled') {
      return cancelSetup(io)
    }

    await initHub(context, { agents })
  }

  try {
    if ((await importExisting(io, context)) === 'cancelled') {
      return deferConnection(io)
    }

    if ((await offerHubSkill(io, context)) === 'cancelled') {
      return deferConnection(io)
    }

    const connection = await connectAgents(io, context, options)
    if (connection === 'declined') {
      return deferConnection(io)
    }

    if (connection === 'failed') {
      return false
    }

    await offerAutosync(io, context)
  } catch (error) {
    if (!(error instanceof HubError)) {
      throw error
    }

    reportError(io, error, options)
    return false
  }

  io.prompts.note(
    [
      `Hub: ${hubDir}`,
      'agents-hub search <topic> to find skills',
      'agents-hub status to check agents',
      'agents-hub settings autosync on|off to change autosync',
      'Leave any time: agents-hub eject',
    ],
    'Setup complete',
  )
  return true
}

type SetupStart = { kind: 'local' } | { kind: 'clone'; url: string }

async function selectStart(io: CliIo): Promise<SetupStart | undefined> {
  const choice = await io.prompts.select('Do you already have a hub on another computer?', [
    { value: 'local', label: 'No, set up a hub here', hint: 'a new one or a folder you have' },
    { value: 'clone', label: 'Yes, connect it', hint: 'by the address of its git repository' },
  ])
  if (choice === undefined) {
    return undefined
  }
  if (choice !== 'clone') {
    return { kind: 'local' }
  }

  const url = await io.prompts.text('Address of the git repository')

  return url === undefined ? undefined : { kind: 'clone', url: url.trim() }
}

// No spinner: git may ask for a password in the terminal.
async function cloneExisting(
  io: CliIo,
  context: HubContext,
  url: string,
  options: GlobalOptions,
): Promise<boolean> {
  try {
    await cloneHub(context, url, { cwd: io.cwd, canPrompt: true })
  } catch (error) {
    if (!(error instanceof HubError)) {
      throw error
    }

    reportError(io, error, options)
    return false
  }

  io.stdout(`Cloned the hub into ${context.hubDir}.`)
  return true
}

async function selectAgents(io: CliIo, context: HubContext): Promise<string[] | undefined> {
  const installed = await findInstalledAgents(context)
  if (installed.length === 0) {
    io.stdout('No installed agents found.')
    return []
  }

  const options = installed.map((agent) => ({ value: agent.id, label: agent.id, hint: agent.home }))
  const initialValues = installed.filter((agent) => !agent.isOptIn).map((agent) => agent.id)

  return io.prompts.multiselect(
    'Which agents should the hub manage? Nothing changes in them yet.',
    options,
    initialValues,
  )
}

async function setupGit(io: CliIo, hubDir: string): Promise<'cancelled' | 'done'> {
  if (await hasGitRepository(hubDir)) {
    return 'done'
  }

  const shouldCreate = await io.prompts.confirm(
    'Create a git repository in the hub? (Keeps history)',
  )
  if (shouldCreate === undefined) {
    return 'cancelled'
  }

  if (!shouldCreate) {
    return 'done'
  }

  try {
    await createGitRepository(hubDir)
  } catch (error) {
    if (!(error instanceof HubError) || error.code !== 'GIT_NOT_FOUND') {
      throw error
    }

    io.stderr(`${io.theme.warning('warning:')} Git not found. Continuing without git.`)
  }

  return 'done'
}

// Only the hub changes here. The agents keep their files until the plan is applied.
async function importExisting(io: CliIo, context: HubContext): Promise<'cancelled' | 'done'> {
  await downloadHubSkills(context)
  const options = { targetIds: [], now: io.now() }
  const preview = await importAgents(context, { ...options, dryRun: true })
  if (preview.items.length === 0 && preview.skipped.length === 0) {
    io.stdout('No instructions or skills to import.')
    return 'done'
  }

  const keptVersions = await chooseVersions(io, preview.conflicts)
  if (keptVersions === undefined) {
    return 'cancelled'
  }

  const imported = await importAgents(context, { ...options, dryRun: false, keptVersions })
  for (const line of renderImportSummary(imported.items, io.theme)) {
    io.stdout(line)
  }
  const warnings = [
    ...renderImportWarnings(imported.skipped, io.theme),
    ...renderSectionConflicts(imported.items, io.theme),
  ]
  for (const warning of warnings) {
    io.stdout(warning)
  }
  showMergedInstructions(io, imported.items)

  return 'done'
}

async function chooseVersions(
  io: CliIo,
  conflicts: VersionConflict[],
): Promise<Map<string, KeptVersion> | undefined> {
  const keptVersions = new Map<string, KeptVersion>()

  for (const { name, versions } of conflicts) {
    const choice = await io.prompts.select(
      `Skill "${name}" has different versions. Which one should all agents use? The rest go to backups.`,
      versions.map((version, index) => ({
        value: String(index),
        label: describeVersion(version),
        hint: version.path,
      })),
    )
    const version = versions[Number(choice)]
    if (choice === undefined || version === undefined) {
      return undefined
    }

    keptVersions.set(name, version.kept)
  }

  return keptVersions
}

function describeVersion({ kept, targetIds }: SkillVersion): string {
  const owners = kept.kind === 'hub' ? ['the hub', ...targetIds] : targetIds

  return `Version from ${owners.join(', ')}`
}

function showMergedInstructions(io: CliIo, items: ImportItem[]): void {
  const files = new Set<string>()
  for (const item of items) {
    if (item.kind === 'instructions') {
      files.add(item.destination)
    }
  }

  if (files.size > 1) {
    io.stdout(`Every agent will read all of these instructions: ${[...files].join(', ')}`)
  }
}

async function offerHubSkill(io: CliIo, context: HubContext): Promise<'cancelled' | 'done'> {
  const { builtin } = (await loadHubConfig(context)).sources
  if (builtin.includes(AGENTS_HUB_SKILL)) {
    return 'done'
  }

  const shouldAdd = await io.prompts.confirm(
    'Add the agents-hub skill so your agents can manage the hub themselves?',
  )
  if (shouldAdd === undefined) {
    return 'cancelled'
  }

  if (shouldAdd) {
    await setBuiltinSkills(context, [...builtin, AGENTS_HUB_SKILL])
  }

  return 'done'
}

async function connectAgents(
  io: CliIo,
  context: HubContext,
  options: GlobalOptions,
): Promise<'connected' | 'declined' | 'failed'> {
  const plan = await syncHub(context, { dryRun: true, targetIds: [], now: io.now() })
  const planLines = renderPlanSummary(plan, io.theme)
  if (planLines.length > 0) {
    planLines.push(io.theme.muted('Every skill by name: agents-hub sync --dry-run'))
  }
  io.prompts.note(planLines, 'Plan')

  const shouldConnect = await io.prompts.confirm(
    'Apply the plan? Current files are backed up and replaced with links to the hub.',
  )
  if (shouldConnect !== true) {
    return 'declined'
  }

  const result = await withSpinner(
    io,
    options,
    { start: 'Syncing agents', success: 'Sync complete', failure: 'Failed to sync agents' },
    () => syncHub(context, { dryRun: false, targetIds: [], now: io.now() }),
    ({ targets }) => hasFailedTargets(targets),
  )
  showSummary(io, options, renderSync(result, io.theme), 'Sync')

  return hasFailedTargets(result.targets) ? 'failed' : 'connected'
}

async function offerAutosync(io: CliIo, context: HubContext): Promise<void> {
  const { targets } = await loadHubConfig(context)
  const settings = await loadMachineSettings(context)
  const shouldAsk = targets.length > 0 && settings.isAutosyncOn === undefined
  if (!shouldAsk) {
    return
  }

  const hasAutostart = getAutostart(context) !== undefined
  const shouldTurnOn = await io.prompts.confirm(
    hasAutostart ? BACKGROUND_SYNC_QUESTION : HOOK_SYNC_QUESTION,
  )
  if (shouldTurnOn === undefined) {
    return
  }

  const hasFailed = await switchAutosync(io, context, shouldTurnOn)
  if (hasFailed) {
    const state = shouldTurnOn ? 'on' : 'off'
    io.stderr(
      `${io.theme.warning('warning:')} The agents are connected, but autosync was not fully turned ${state}. Try again: agents-hub settings autosync ${state}`,
    )
  }
}

// The agents are connected by now, so no failure here may fail the setup.
async function switchAutosync(
  io: CliIo,
  context: HubContext,
  shouldTurnOn: boolean,
): Promise<boolean> {
  try {
    if (shouldTurnOn) {
      const result = await turnAutosyncOn(context, getOwnCommand())
      printTurnedOn(io, result)
      return result.failures.length > 0
    }

    const result = await turnAutosyncOff(context, context)
    printTurnedOff(io, result)
    return result.failures.length > 0
  } catch (error) {
    io.stderr(
      `${io.theme.error('error:')} ${error instanceof Error ? error.message : String(error)}`,
    )
    return true
  }
}

function deferConnection(io: CliIo): false {
  io.stdout('Run agents-hub sync when you are ready.')
  return false
}

function cancelSetup(io: CliIo): false {
  io.stdout('Setup cancelled.')
  return false
}
