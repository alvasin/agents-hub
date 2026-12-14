import { join } from 'node:path'
import type { AgentAdapter } from '../adapters/agent-adapter'

// Puts one instruction file and a link per skill into the home, like a typical agent.
export const testAdapter: AgentAdapter = {
  id: 'test-agent',
  defaultHome: '~/.test-agent',
  importLayout: { instructionsFile: 'AGENTS.md', skillsDir: 'skills' },
  desiredState: (context) => {
    const instructionsFile = {
      kind: 'file' as const,
      path: join(context.home, 'AGENTS.md'),
      content: context.instructions.map((file) => `@${file.path}`).join('\n'),
    }

    const skillLinks = context.skills.map((skill) => ({
      kind: 'link' as const,
      path: join(context.home, 'skills', skill.name),
      target: skill.dir,
    }))

    return [instructionsFile, ...skillLinks]
  },
}
