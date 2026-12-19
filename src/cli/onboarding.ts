import { setBuiltinSkills } from '../core/config/edit-config'
import { loadHubConfig } from '../core/config/load-config'
import type { HubContext } from '../core/context'
import { importAgents } from '../core/import/import-agents'
import type { ImportItem, ImportMode } from '../core/import/plan-import'
import { hasGitRepository } from '../core/init/git-hooks'
import { createGitRepository } from '../core/init/git-repository'
import { findInstalledAgents, hasHubConfig, initHub } from '../core/init/init-hub'
import { findAgentSkills } from '../core/skills/agent-skills'
import { AGENTS_HUB_SKILL } from '../core/skills/builtin-skills'
import { syncHub } from '../core/sync/sync-hub'
import { HubError } from '../platform/errors'
import type { CliIo } from './cli-io'
import { createCliContext, type GlobalOptions } from './create-context'
import { showSummary, withSpinner } from './feedback'
import { hasFailures, renderImportItems, renderImportWarnings, renderSync } from './output'
import { reportError } from './run-command'

const REFERENCE_PREFIX = 'reference:'

export async function runOnboarding(io: CliIo, options: GlobalOptions): Promise<boolean> {
  io.prompts.note(
    [
      'Pick a hub folder and the agents it manages.',
      'Collect what your agents already have: merge them all or follow one agent.',
      'Review the plan; your agents change only after you apply it.',
    ],
    'Welcome to agents-hub',
  )

  const folder = await io.prompts.text('Hub folder', { defaultValue: '~/agents-hub' })
  if (folder === undefined) {
    return cancelSetup(io)
  }

  const context = await createCliContext({ ...options, hub: folder }, io)
  const { hubDir } = context

  if (await hasHubConfig(hubDir)) {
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
      'Turn off auto sync: sync.auto: false in agents-hub.yaml',
      'Leave any time: agents-hub eject',
    ],
    'Setup complete',
  )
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

async function importExisting(io: CliIo, context: HubContext): Promise<'cancelled' | 'done'> {
  await reportAgentSkills(io, context)
  const preview = await importAgents(context, { dryRun: true, targetIds: [] })
  // An agent whose skills all clash by name still has something to choose between.
  const findings = [...preview.items, ...preview.skipped]
  const targetIds = [...new Set(findings.map((finding) => finding.targetId))]
  if (targetIds.length === 0) {
    io.stdout('No instructions or skills to import.')
    return 'done'
  }

  const mode = await chooseImportMode(io, targetIds, preview.items)
  if (mode === undefined) {
    return 'cancelled'
  }

  const imported = await importAgents(context, { dryRun: false, targetIds: [], mode })
  for (const line of renderImportItems(imported.items, io.theme)) {
    io.stdout(line)
  }
  for (const warning of renderImportWarnings(imported.skipped, io.theme)) {
    io.stdout(warning)
  }

  return 'done'
}

// Import leaves them out, so the user should know they exist and how to share one.
async function reportAgentSkills(io: CliIo, context: HubContext): Promise<void> {
  const skills = await findAgentSkills(context, await loadHubConfig(context))

  const targetIds = [...new Set(skills.map((skill) => skill.targetId))]
  for (const targetId of targetIds) {
    const count = skills.filter((skill) => skill.targetId === targetId).length
    io.stdout(
      `${targetId} has ${formatCount(count, 'built-in skill')}; they stay with it and are not imported.`,
    )
  }
  if (targetIds.length > 0) {
    io.stdout('To give one to every agent: agents-hub skills share <name> --from <target>')
  }
}

// Declining is a cancel: connecting without importing would replace the agents' files.
async function chooseImportMode(
  io: CliIo,
  targetIds: string[],
  items: ImportItem[],
): Promise<ImportMode | undefined> {
  const [onlyTargetId] = targetIds
  if (targetIds.length === 1 && onlyTargetId !== undefined) {
    const shouldImport = await io.prompts.confirm(
      `Import what ${onlyTargetId} has into the hub? ${describeFindings(onlyTargetId, items)}`,
    )
    if (shouldImport !== true) {
      return undefined
    }

    return { kind: 'merge' }
  }

  const choice = await io.prompts.select('How should the hub start?', [
    {
      value: 'merge',
      label: 'Merge all agents',
      hint: 'every distinct skill and the instructions of all agents go to the hub',
    },
    ...targetIds.map((targetId) => ({
      value: `${REFERENCE_PREFIX}${targetId}`,
      label: `Use ${targetId} as the reference (${describeFindings(targetId, items)})`,
      hint: 'other agents get its instructions and its version of shared skills',
    })),
  ])
  if (choice === undefined) {
    return undefined
  }

  if (choice.startsWith(REFERENCE_PREFIX)) {
    return { kind: 'reference', targetId: choice.slice(REFERENCE_PREFIX.length) }
  }

  return { kind: 'merge' }
}

function describeFindings(targetId: string, items: ImportItem[]): string {
  const targetItems = items.filter((item) => item.targetId === targetId)
  const instructionsCount = targetItems.filter((item) => item.kind === 'instructions').length
  const skillsCount = targetItems.filter((item) => item.kind === 'skill').length

  return `${formatCount(instructionsCount, 'instructions file')}, ${formatCount(skillsCount, 'skill')}`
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

function formatCount(count: number, singular: string): string {
  const label = count === 1 ? singular : `${singular}s`
  return `${count} ${label}`
}

async function connectAgents(
  io: CliIo,
  context: HubContext,
  options: GlobalOptions,
): Promise<'connected' | 'declined' | 'failed'> {
  const plan = await syncHub(context, { dryRun: true, targetIds: [], now: io.now() })
  io.prompts.note(renderSync(plan, io.theme), 'Plan')

  const shouldConnect = await io.prompts.confirm(
    'Apply the plan? Current files are backed up and replaced with links to the hub.',
  )
  if (shouldConnect !== true) {
    return 'declined'
  }

  const outcomes = await withSpinner(
    io,
    options,
    { start: 'Syncing agents', success: 'Sync complete', failure: 'Failed to sync agents' },
    () => syncHub(context, { dryRun: false, targetIds: [], now: io.now() }),
    hasFailures,
  )
  showSummary(io, options, renderSync(outcomes, io.theme), 'Sync')

  return hasFailures(outcomes) ? 'failed' : 'connected'
}

function deferConnection(io: CliIo): false {
  io.stdout('Run agents-hub sync when you are ready.')
  return false
}

function cancelSetup(io: CliIo): false {
  io.stdout('Setup cancelled.')
  return false
}
