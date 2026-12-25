import { join } from 'node:path'
import type { AgentAdapter } from '../agent-adapter'
import { agentsSharedAdapter } from '../agents-shared'
import {
  composeInstructions,
  instructionEntries,
  sharedSkillsNotices,
  skillLinkEntries,
} from '../shared/agent-files'
import { geminiCliMcp } from './gemini-cli-mcp'

export const geminiCliAdapter: AgentAdapter = {
  id: 'gemini-cli',
  defaultHome: '~/.gemini',
  readsSkillsOf: [agentsSharedAdapter.id],
  importLayout: { instructionsFile: 'GEMINI.md', skillsDir: 'skills' },
  mcp: geminiCliMcp,
  desiredState: (context) => [
    ...instructionEntries(context, 'GEMINI.md', composeInstructions),
    ...skillLinkEntries(context, join(context.home, 'skills')),
  ],
  notices: (context) =>
    sharedSkillsNotices(context, 'GEMINI_SKILLS_DUPLICATED', 'Gemini CLI', [agentsSharedAdapter]),
}
