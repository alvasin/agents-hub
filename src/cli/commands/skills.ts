import type { Command } from 'commander'
import { type AgentSkill, findAgentSkills, shareAgentSkill } from '../../core/skills/agent-skills'
import {
  getSkills,
  isSkillEnabled,
  removeSkill,
  setSkillsEnabled,
} from '../../core/skills/manage-skills'
import { skillUnknown } from '../../core/skills/skill-errors'
import type { CliIo } from '../cli-io'
import { createCliContext } from '../create-context'
import { hasFailures, renderSync } from '../output'
import { isInteractive } from '../prompts'
import { EXIT_ERROR, EXIT_OK, runCommand } from '../run-command'
import type { Theme } from '../theme'

const DESCRIPTION_WIDTH = 60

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
    .description('list skills')
    .action(
      runCommand<Options>(io, setExitCode, async (options) => {
        const context = await createCliContext(options, io)
        const state = await getSkills(context, options.workspace)
        const skills = state.skills.map((skill) => ({
          name: skill.name,
          origin: skill.origin.kind,
          ...(skill.origin.kind === 'remote' ? { source: skill.origin.source } : {}),
          isEnabled: isSkillEnabled(state.selector, skill.name),
          ...(skill.description === undefined ? {} : { description: skill.description }),
        }))
        const agentSkills = await findAgentSkills(context, state.config)
        if (options.json) {
          const agentEntries = agentSkills.map((skill) => ({
            name: skill.name,
            origin: 'agent',
            target: skill.targetId,
            ...(skill.description === undefined ? {} : { description: skill.description }),
          }))
          io.stdout(JSON.stringify([...skills, ...agentEntries], null, 2))
          return EXIT_OK
        }

        for (const skill of skills) {
          io.stdout(formatSkillLine(skill))
        }
        const hubNames = new Set(skills.map((skill) => skill.name))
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
    .command('share')
    .argument('<name>')
    .option('--from <target>', 'target whose built-in skill to copy')
    .option('--workspace <name>', 'workspace name')
    .description("copy an agent's built-in skill into the hub, so every agent gets it")
    .action(
      runCommand<Options>(io, setExitCode, async (options, args) => {
        const context = await createCliContext(options, io)
        const result = await shareAgentSkill(context, {
          name: args[0] as string,
          from: options.from,
          workspace: options.workspace,
          now: io.now(),
        })
        if (options.json) {
          io.stdout(JSON.stringify(result, null, 2))
          return hasFailures(result.outcomes) ? EXIT_ERROR : EXIT_OK
        }

        io.stdout(`copied ${result.name} from ${result.from} to ${result.destination}`)
        for (const line of renderSync(result.outcomes, io.theme)) {
          io.stdout(line)
        }

        return hasFailures(result.outcomes) ? EXIT_ERROR : EXIT_OK
      }),
    )
  group
    .command('remove')
    .argument('<name>')
    .option('--workspace <name>', 'workspace name')
    .option('--yes', 'confirm local deletion')
    .description('remove a skill')
    .action(
      runCommand<Options>(io, setExitCode, async (options, args) => {
        const context = await createCliContext(options, io)
        const name = args[0] as string
        const state = await getSkills(context, options.workspace)
        const skill = state.skills.find((item) => item.name === name)
        if (skill === undefined) {
          throw skillUnknown(name)
        }
        let confirmed = options.yes === true
        if (skill.origin.kind === 'local' && !confirmed && isInteractive(io, options)) {
          confirmed = (await io.prompts.confirm(`Remove local skill "${name}"?`)) === true
          if (!confirmed) {
            io.stdout('Cancelled.')
            return EXIT_OK
          }
        }
        const outcomes = await removeSkill(context, options.workspace, name, io.now(), {
          isConfirmed: confirmed,
        })
        if (options.json) {
          io.stdout(JSON.stringify({ removed: name, targets: outcomes }, null, 2))
          return hasFailures(outcomes) ? EXIT_ERROR : EXIT_OK
        }

        io.stdout(`removed ${name}`)
        for (const line of renderSync(outcomes, io.theme)) {
          io.stdout(line)
        }

        return hasFailures(outcomes) ? EXIT_ERROR : EXIT_OK
      }),
    )
}

function formatSkillLine(skill: {
  name: string
  origin: string
  source?: string
  isEnabled: boolean
  description?: string
}): string {
  let state = 'disabled'
  if (skill.isEnabled) {
    state = 'enabled'
  }

  let line = `${skill.name}  ${skill.source ?? skill.origin}  ${state}`
  if (skill.description !== undefined) {
    line += `  ${shortenDescription(skill.description)}`
  }

  return line
}

// Agent skills come last, one group per target: they are the agent's, not the hub's.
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

// Full descriptions run to several lines; the list shows a one-line preview.
export function shortenDescription(description: string): string {
  const text = description.replaceAll(/\s+/g, ' ').trim()
  if (text.length <= DESCRIPTION_WIDTH) {
    return text
  }

  return `${text.slice(0, DESCRIPTION_WIDTH - 1).trimEnd()}…`
}
