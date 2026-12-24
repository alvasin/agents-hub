import { join } from 'node:path'
import type { AgentAdapter } from './agent-adapter'
import {
  composeInstructions,
  instructionEntries,
  sharedSkillsNotices,
  skillLinkEntries,
} from './agent-files'
import { agentsSharedAdapter } from './agents-shared'

export const geminiCliAdapter: AgentAdapter = {
  id: 'gemini-cli',
  defaultHome: '~/.gemini',
  readsSkillsOf: [agentsSharedAdapter.id],
  importLayout: { instructionsFile: 'GEMINI.md', skillsDir: 'skills' },
  desiredState: (context) => [
    ...instructionEntries(context, 'GEMINI.md', composeInstructions),
    ...skillLinkEntries(context, join(context.home, 'skills')),
  ],
  notices: (context) =>
    sharedSkillsNotices(context, 'GEMINI_SKILLS_DUPLICATED', 'Gemini CLI', [agentsSharedAdapter]),
}
