import { join } from 'node:path'
import type { AgentAdapter } from '../agent-adapter'
import { agentsSharedAdapter } from '../agents-shared'
import {
  composeInstructions,
  instructionEntries,
  sharedSkillsNotices,
  skillLinkEntries,
} from '../shared/agent-files'
import { copilotCliMcp } from './copilot-cli-mcp'

export const copilotCliAdapter: AgentAdapter = {
  id: 'copilot-cli',
  defaultHome: '~/.copilot',
  homeEnv: 'COPILOT_HOME',
  readsSkillsOf: [agentsSharedAdapter.id],
  importLayout: { instructionsFile: 'copilot-instructions.md', skillsDir: 'skills' },
  mcp: copilotCliMcp,
  desiredState: (context) => [
    ...instructionEntries(context, 'copilot-instructions.md', composeInstructions),
    ...skillLinkEntries(context, join(context.home, 'skills')),
  ],
  notices: (context) =>
    sharedSkillsNotices(context, 'COPILOT_SKILLS_DUPLICATED', 'Copilot CLI', [agentsSharedAdapter]),
}
