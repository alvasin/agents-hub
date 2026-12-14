import { join } from 'node:path'
import type { AgentAdapter } from './agent-adapter'
import { importInstructions, instructionEntries, skillLinkEntries } from './agent-files'

export const claudeCodeAdapter: AgentAdapter = {
  id: 'claude-code',
  defaultHome: '~/.claude',
  homeEnv: 'CLAUDE_CONFIG_DIR',
  importLayout: { instructionsFile: 'CLAUDE.md', skillsDir: 'skills' },
  desiredState: (context) => [
    ...instructionEntries(context, 'CLAUDE.md', importInstructions),
    ...skillLinkEntries(context, join(context.home, 'skills')),
  ],
}
