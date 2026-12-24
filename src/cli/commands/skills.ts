import type { Command } from 'commander'
import type { HubContext } from '../../core/context'
import { loadMachineSettings } from '../../core/machine-settings'
import { type AgentSkill, findAgentSkills } from '../../core/skills/agent-skills'
import { findSkillChoices, keepSkill } from '../../core/skills/keep-skill'
import { getSkills, setSkillsEnabled } from '../../core/skills/manage-skills'
import {
  planSkillRemoval,
  removeSkill,
  type SkillRemovalPlan,
} from '../../core/skills/remove-skill'
import { findSkillLibrary } from '../../core/skills/skill-library'
import { HubError } from '../../platform/errors'
import type { CliIo } from '../cli-io'
import { createCliContext, type GlobalOptions, getMachineLookup } from '../create-context'
import { hasFailures, renderSync } from '../output'
import { isInteractive } from '../prompts'
import { EXIT_ERROR, EXIT_OK, runCommand } from '../run-command'
import {
  renderBackups,
  renderLibrary,
  renderRemoval,
  shortenDescription,
  toLibraryJson,
} from '../skill-library-output'
import type { Theme } from '../theme'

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

        if (options.json) {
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
          const result = await setSkillsEnabled(
            context,
            options.workspace,
            names,
            enabled,
            io.now(),
          )
          if (options.json) {
            io.stdout(JSON.stringify(result, null, 2))
            return hasFailures(result.outcomes) ? EXIT_ERROR : EXIT_OK
          }

          for (const name of names) {
            if (result.changed.includes(name)) {
              io.stdout(`${verb}d ${name}`)
            } else {
              io.stdout(`${name} is already ${enabled ? 'enabled' : 'disabled'}`)
            }
          }
          for (const line of renderSync(result.outcomes, io.theme)) {
            io.stdout(line)
          }

          return hasFailures(result.outcomes) ? EXIT_ERROR : EXIT_OK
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

        const { backups, outcomes } = await keepSkill(
          context,
          options.workspace,
          name,
          from,
          io.now(),
        )
        if (options.json) {
          io.stdout(JSON.stringify({ kept: name, from, backups, targets: outcomes }, null, 2))
          return hasFailures(outcomes) ? EXIT_ERROR : EXIT_OK
        }

        io.stdout(`kept ${name} from ${from}`)
        for (const line of [
          ...renderBackups(backups, io.theme),
          ...renderSync(outcomes, io.theme),
        ]) {
          io.stdout(line)
        }

        return hasFailures(outcomes) ? EXIT_ERROR : EXIT_OK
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
        const { outcomes, backups, leftFolders } = removal
        if (options.json) {
          const left = leftFolders.map(({ targetId, path, handsOff }) => ({
            target: targetId,
            path,
            reason: handsOff,
          }))
          io.stdout(JSON.stringify({ removed: name, backups, left, targets: outcomes }, null, 2))
          return hasFailures(outcomes) ? EXIT_ERROR : EXIT_OK
        }

        for (const line of renderRemoval(name, removal, io.theme)) {
          io.stdout(line)
        }
        for (const line of renderSync(outcomes, io.theme)) {
          io.stdout(line)
        }

        return hasFailures(outcomes) ? EXIT_ERROR : EXIT_OK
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

  return io.prompts.select(
    `Which "${name}" should every agent use? The rest go to backups.`,
    choices.map(({ from, owners, path }) => ({
      value: from,
      label: `From ${owners.join(', ')}`,
      hint: path,
    })),
  )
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
