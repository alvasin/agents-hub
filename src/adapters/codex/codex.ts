import { join } from 'node:path'
import { z } from 'zod'
import { parseAdapterOptions } from '../adapter-options'
import type { AdapterNotice, AgentAdapter, TargetContext } from '../agent-adapter'
import { agentsSharedAdapter } from '../agents-shared'
import { composeInstructions, instructionEntries, skillLinkEntries } from '../shared/agent-files'
import { codexMcp } from './codex-mcp'
import { codexPlugins } from './codex-plugins'

// `home`: skills go to $CODEX_HOME/skills, so every profile keeps its own set. Codex still reads
// that folder but marks it deprecated.
// `shared`: skills are left to the agents-shared target (see agents-shared.ts), one set for all
// profiles.
const optionsSchema = z.strictObject({
  skillsLocation: z.enum(['home', 'shared']).default('home'),
})

// Several targets with different homes are Codex profiles: each gets its own AGENTS.md.
export const codexAdapter: AgentAdapter = {
  id: 'codex',
  defaultHome: '~/.codex',
  homeEnv: 'CODEX_HOME',
  readsSkillsOf: [agentsSharedAdapter.id],
  importLayout: {
    instructionsFile: 'AGENTS.md',
    skillsDir: 'skills',
    agentSkillsDirs: ['skills/.system'],
  },
  mcp: codexMcp,
  plugins: codexPlugins,
  desiredState: (context) => {
    const { skillsLocation } = parseAdapterOptions(optionsSchema, context)
    const instructions = instructionEntries(context, 'AGENTS.md', composeInstructions)
    if (skillsLocation === 'shared') {
      return instructions
    }

    return [...instructions, ...skillLinkEntries(context, join(context.home, 'skills'))]
  },
  notices: (context) => {
    const { skillsLocation } = parseAdapterOptions(optionsSchema, context)
    const hasSharedTarget = context.configuredAgents.includes(agentsSharedAdapter.id)

    if (skillsLocation === 'shared') {
      if (hasSharedTarget) {
        return []
      }

      return [sharedTargetMissing()]
    }

    return homeSkillsNotices(context, hasSharedTarget)
  },
}

function homeSkillsNotices(context: TargetContext, hasSharedTarget: boolean): AdapterNotice[] {
  if (context.skills.length === 0) {
    return []
  }

  const notices: AdapterNotice[] = [
    {
      code: 'CODEX_HOME_SKILLS_DEPRECATED',
      message:
        'Codex marks $CODEX_HOME/skills as deprecated; if it stops reading them, set "skillsLocation: shared" and add an agents-shared target',
    },
  ]
  if (hasSharedTarget) {
    notices.push({
      code: 'CODEX_SKILLS_DUPLICATED',
      message:
        'Codex also reads ~/.agents/skills from the agents-shared target, so skills may appear twice; set "skillsLocation: shared"',
    })
  }

  return notices
}

function sharedTargetMissing(): AdapterNotice {
  return {
    code: 'CODEX_SHARED_TARGET_MISSING',
    message:
      '"skillsLocation: shared" leaves skills to the agents-shared target, but the config has none',
  }
}
