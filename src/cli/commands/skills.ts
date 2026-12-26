import type { Command } from 'commander'
import { setSkillsEnabled } from '../../core/changes/enable-skills'
import { findSkillChoices, keepSkill } from '../../core/changes/keep-skill'
import {
  planSkillRemoval,
  removeSkill,
  type SkillRemovalPlan,
} from '../../core/changes/remove-skill'
import type { HubContext } from '../../core/context'
import { loadMachineSettings } from '../../core/machine-settings'
import { type AgentSkill, findAgentSkills } from '../../core/skills/agent-skills'
import { getSkills } from '../../core/skills/get-skills'
import { findSkillLibrary } from '../../core/skills/skill-library'
import { hasFailedSync } from '../../core/sync/sync-after-change'
import { HubError } from '../../platform/errors'
import { selectSkillChoice } from '../menus/select-skill-choice'
import {
  renderBackups,
  renderLibrary,
  renderRemoval,
  shortenDescription,
  toLibraryJson,
} from '../output/skill-library-output'
import { renderUnavailableSources, toSyncJson } from '../output/sync-output'
import type { Theme } from '../output/theme'
import type { CliIo } from '../runtime/cli-io'
import { createCliContext, getMachineLookup } from '../runtime/create-context'
import type { GlobalOptions } from '../runtime/global-options'
import { isInteractive } from '../runtime/interaction'
import { EXIT_ERROR, EXIT_OK, runCommand } from '../runtime/run-command'
import { showSync } from '../runtime/show-sync'

type Options = { workspace?: string; yes?: boolean; from?: string }

export function registerSkillsCommand(
  program: Command,
  io: CliIo,
  setExitCode: (code: number) => void,
): void {
  const group = program.command('skills').description('manage hub skills')
  group
    .command('list')
    .option('--workspace <name>', 'workspace name')
    .description('list skills: shared, only in one agent and why, disabled')
    .action(
      runCommand<Options>(io, setExitCode, async (options) => {
        const context = await createCliContext(options, io)
        const state = await getSkills(context, options.workspace)
        const library = await findSkillLibrary(context, state)
        // Agent skills are the agent's business; debug mode shows them for troubleshooting.
        const { isDebug } = await loadMachineSettings(getMachineLookup(io))
        let agentSkills: AgentSkill[] = []
        if (isDebug) {
          agentSkills = await findAgentSkills(context, state.config)
        }

        // Sources with a copy are marked next to their skills.
        const missingSources = state.unavailableSources.filter((source) => !source.hasCopy)

        if (options.json) {
          for (const { error } of missingSources) {
            context.logger.child('sources').warn(error.message)
          }

          const agentEntries = agentSkills.map((skill) => ({
            name: skill.name,
            origin: 'agent',
            group: 'agent-only',
            target: skill.targetId,
            reason: 'built-in',
            ...(skill.description === undefined ? {} : { description: skill.description }),
          }))
          io.stdout(JSON.stringify([...toLibraryJson(library), ...agentEntries], null, 2))
          return EXIT_OK
        }

        for (const line of renderLibrary(library, io.theme)) {
          io.stdout(line)
        }
        for (const line of renderUnavailableSources(missingSources, io.theme)) {
          io.stdout(line)
        }
        const hubNames = new Set(state.skills.map((skill) => skill.name))
        for (const line of formatAgentSkills(agentSkills, hubNames, io.theme)) {
          io.stdout(line)
        }

        return EXIT_OK
      }),
    )
  for (const enabled of [false, true]) {
    const verb = enabled ? 'enable' : 'disable'
    group
      .command(verb)
      .argument('<names...>')
      .option('--workspace <name>', 'workspace name')
      .description(`${verb} skills`)
      .action(
        runCommand<Options>(io, setExitCode, async (options, args) => {
          const context = await createCliContext(options, io)
          const names = args[0] as string[]
          const { changed, sync } = await setSkillsEnabled(
            context,
            options.workspace,
            names,
            enabled,
            io.now(),
          )
          if (options.json) {
            const { targets: outcomes, unavailableSources, error } = toSyncJson(sync)
            io.stdout(JSON.stringify({ changed, outcomes, unavailableSources, error }, null, 2))
            return hasFailedSync(sync) ? EXIT_ERROR : EXIT_OK
          }

          for (const name of names) {
            if (changed.includes(name)) {
              io.stdout(`${verb}d ${name}`)
            } else {
              io.stdout(`${name} is already ${enabled ? 'enabled' : 'disabled'}`)
            }
          }
          showSync(io, options, sync, 'Sync')

          return hasFailedSync(sync) ? EXIT_ERROR : EXIT_OK
        }),
      )
  }
  group
    .command('keep')
    .argument('<name>')
    .option('--from <owner>', 'whose content to keep: "hub" or an agent')
    .option('--workspace <name>', 'workspace name')
    .description('choose the content of a skill that differs, for every agent')
    .action(
      runCommand<Options>(io, setExitCode, async (options, args) => {
        const context = await createCliContext(options, io)
        const name = args[0] as string
        const from = options.from ?? (await askWhichToKeep(io, options, context, name))
        if (from === undefined) {
          io.stdout('Cancelled.')
          return EXIT_OK
        }

        const { backups, sync } = await keepSkill(context, options.workspace, name, from, io.now())
        if (options.json) {
          io.stdout(JSON.stringify({ kept: name, from, backups, ...toSyncJson(sync) }, null, 2))
          return hasFailedSync(sync) ? EXIT_ERROR : EXIT_OK
        }

        io.stdout(`kept ${name} from ${from}`)
        for (const line of renderBackups(backups, io.theme)) {
          io.stdout(line)
        }
        showSync(io, options, sync, 'Sync')

        return hasFailedSync(sync) ? EXIT_ERROR : EXIT_OK
      }),
    )
  group
    .command('remove')
    .argument('<name>')
    .option('--workspace <name>', 'workspace name')
    .option('--yes', 'confirm moving its folders to backups')
    .description('remove a skill')
    .action(
      runCommand<Options>(io, setExitCode, async (options, args) => {
        const context = await createCliContext(options, io)
        const name = args[0] as string
        const plan = await planSkillRemoval(context, options.workspace, name)
        let isConfirmed = options.yes === true
        if (plan.needsConfirmation && !isConfirmed && isInteractive(io, options)) {
          isConfirmed = (await io.prompts.confirm(describeRemoval(plan))) === true
          if (!isConfirmed) {
            io.stdout('Cancelled.')
            return EXIT_OK
          }
        }

        const removal = await removeSkill(context, options.workspace, name, io.now(), {
          isConfirmed,
        })
        const { sync, backups, leftFolders } = removal
        if (options.json) {
          const left = leftFolders.map(({ targetId, path, handsOff }) => ({
            target: targetId,
            path,
            reason: handsOff,
          }))
          io.stdout(JSON.stringify({ removed: name, backups, left, ...toSyncJson(sync) }, null, 2))
          return hasFailedSync(sync) ? EXIT_ERROR : EXIT_OK
        }

        for (const line of renderRemoval(name, removal, io.theme)) {
          io.stdout(line)
        }
        showSync(io, options, sync, 'Sync')

        return hasFailedSync(sync) ? EXIT_ERROR : EXIT_OK
      }),
    )
}

async function askWhichToKeep(
  io: CliIo,
  options: Options & GlobalOptions,
  context: HubContext,
  name: string,
): Promise<string | undefined> {
  const choices = await findSkillChoices(context, options.workspace, name)
  if (!isInteractive(io, options)) {
    const known = choices.map((choice) => choice.from).join(', ')
    throw new HubError('CLI_MISSING_ARGUMENT', `missing option '--from', one of: ${known}`)
  }

  return selectSkillChoice(io, name, choices)
}

function describeRemoval({ skill, ownFolders }: SkillRemovalPlan): string {
  const lines = [`Remove "${skill.name}" from the hub and all agents?`]
  if (skill.origin.kind === 'local') {
    lines.push('The hub folder goes to backups.')
  }
  for (const { targetId } of ownFolders) {
    lines.push(`${targetId} has its own folder with this name, it goes to backups too.`)
  }

  return lines.join('\n')
}

// Agent skills (debug mode only) come last, one group per target: they are the agent's.
function formatAgentSkills(skills: AgentSkill[], hubNames: Set<string>, theme: Theme): string[] {
  const lines: string[] = []
  const targetIds = [...new Set(skills.map((skill) => skill.targetId))]

  for (const targetId of targetIds) {
    lines.push('', `built into ${targetId} (the hub leaves them to the agent):`)
    for (const skill of skills.filter((item) => item.targetId === targetId)) {
      let line = `  ${skill.name} ${theme.agent(skill.agent, `(${skill.targetId})`)}`
      if (hubNames.has(skill.name)) {
        line += '  also in hub'
      }
      if (skill.description !== undefined) {
        line += `  ${shortenDescription(skill.description)}`
      }
      lines.push(line)
    }
  }

  return lines
}
