import { type Command, CommanderError } from 'commander'
import { loadHubConfig } from '../core/config/load-config'
import { type AgentSkill, findAgentSkills } from '../core/skills/agent-skills'
import { getSkills, isSkillEnabled } from '../core/skills/manage-skills'
import { describeSource } from '../core/sources/restore-sources'
import { HubError } from '../platform/errors'
import type { CliIo } from './cli-io'
import { createCliContext, type GlobalOptions } from './create-context'
import { globalCommandOptions } from './prompts'
import { reportError } from './run-command'

const MENU_OPTIONS = [
  {
    value: 'sync',
    label: 'Sync agents',
    hint: 'link hub skills and instructions into every agent',
  },
  { value: 'status', label: 'Status', hint: 'show what sync would change, without changing it' },
  { value: 'doctor', label: 'Doctor', hint: 'check the hub, config and agent links for problems' },
  {
    value: 'search',
    label: 'Find and add skills',
    hint: 'search the skills catalog and install one',
  },
  { value: 'skills', label: 'Manage skills', hint: 'disable, enable or remove an installed skill' },
  { value: 'update', label: 'Update sources', hint: 'pull the latest skills from remote sources' },
  {
    value: 'remove',
    label: 'Remove a source',
    hint: 'stop using a remote source and unlink its skills',
  },
  { value: 'quit', label: 'Quit' },
]

type CreateProgram = (io: CliIo, setExitCode: (code: number) => void) => Command

export async function showMenu(
  io: CliIo,
  options: GlobalOptions,
  createProgram: CreateProgram,
): Promise<void> {
  while (true) {
    const choice = await io.prompts.select('What would you like to do?', MENU_OPTIONS)
    if (choice === undefined || choice === 'quit') {
      return
    }

    let args = [choice]
    if (choice === 'remove') {
      const source = await selectSource(io, options)
      if (source === undefined) {
        continue
      }

      args = ['remove', source]
    }

    if (choice === 'skills') {
      const skillArgs = await selectSkillAction(io, options)
      if (skillArgs === undefined) {
        continue
      }

      args = skillArgs
    }

    const program = createProgram(io, () => {})
    overrideExits(program)
    try {
      await program.parseAsync(['node', 'agents-hub', ...globalCommandOptions(options), ...args])
    } catch (error) {
      if (!(error instanceof CommanderError)) {
        throw error
      }
    }
  }
}

async function selectSource(io: CliIo, options: GlobalOptions): Promise<string | undefined> {
  try {
    const context = await createCliContext(options, io)
    const config = await loadHubConfig(context)
    const sources = config.sources.remote.map((source) => describeSource(source).id)
    if (sources.length === 0) {
      io.stdout('No remote sources configured.')
      return undefined
    }

    return await io.prompts.select(
      'Choose a source to remove',
      sources.map((source) => ({ value: source, label: source })),
    )
  } catch (error) {
    if (!(error instanceof HubError)) {
      throw error
    }

    reportError(io, error, options)
    return undefined
  }
}

// Commander exits the process on errors and --help; the menu must survive both.
function overrideExits(command: Command): void {
  command.exitOverride()
  for (const subcommand of command.commands) {
    overrideExits(subcommand)
  }
}

// Hub skill names never contain a colon, so the prefix cannot clash with one.
const AGENT_SKILL_PREFIX = 'agent-skill:'

async function selectAgentSkillAction(io: CliIo, skill: AgentSkill): Promise<string[] | undefined> {
  const action = await io.prompts.select(`What to do with ${skill.name}?`, [
    {
      value: 'share',
      label: 'Share with all agents',
      hint: `copy it from ${skill.targetId} into the hub; the agent keeps its own copy`,
    },
    { value: 'back', label: 'Back' },
  ])
  if (action !== 'share') {
    return undefined
  }

  return ['skills', 'share', skill.name, '--from', skill.targetId]
}

async function selectSkillAction(io: CliIo, options: GlobalOptions): Promise<string[] | undefined> {
  try {
    const context = await createCliContext(options, io)
    const { skills, selector, config } = await getSkills(context)
    const agentSkills = await findAgentSkills(context, config)
    if (skills.length === 0 && agentSkills.length === 0) {
      io.stdout('No skills in the hub.')
      return undefined
    }

    const hubOptions = skills.map((skill) => ({
      value: skill.name,
      label: isSkillEnabled(selector, skill.name) ? skill.name : `${skill.name}  (disabled)`,
      hint: skill.origin.kind === 'remote' ? skill.origin.source : skill.origin.kind,
    }))
    const agentOptions = agentSkills.map((skill, index) => ({
      value: `${AGENT_SKILL_PREFIX}${index}`,
      label: `${skill.name}  ${io.theme.agent(skill.agent, `(${skill.targetId})`)}`,
      hint: 'belongs to the agent; can be shared with every agent',
    }))
    const name = await io.prompts.select('Choose a skill', [...hubOptions, ...agentOptions])
    if (name === undefined) {
      return undefined
    }

    if (name.startsWith(AGENT_SKILL_PREFIX)) {
      const agentSkill = agentSkills[Number(name.slice(AGENT_SKILL_PREFIX.length))]
      if (agentSkill === undefined) {
        return undefined
      }

      return selectAgentSkillAction(io, agentSkill)
    }

    const toggle = isSkillEnabled(selector, name) ? 'disable' : 'enable'
    const action = await io.prompts.select(`What to do with ${name}?`, [
      {
        value: toggle,
        label: toggle === 'disable' ? 'Disable' : 'Enable',
        hint: 'keep its files, change only whether agents get it',
      },
      {
        value: 'remove',
        label: 'Remove',
        hint: 'delete a local skill, or drop it from its source',
      },
      { value: 'back', label: 'Back' },
    ])
    if (action === undefined || action === 'back') {
      return undefined
    }

    return ['skills', action, name]
  } catch (error) {
    if (!(error instanceof HubError)) {
      throw error
    }

    reportError(io, error, options)
    return undefined
  }
}
