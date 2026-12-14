import { join } from 'node:path'
import type { AgentAdapter } from './agent-adapter'
import { composeInstructions, instructionEntries, skillLinkEntries } from './agent-files'

// Several targets with different homes are Codex profiles: each gets its own AGENTS.md and skills.
export const codexAdapter: AgentAdapter = {
  id: 'codex',
  defaultHome: '~/.codex',
  homeEnv: 'CODEX_HOME',
  desiredState: (context) => [
    ...instructionEntries(context, 'AGENTS.md', composeInstructions),
    ...skillLinkEntries(context, join(context.home, 'skills')),
  ],
}
