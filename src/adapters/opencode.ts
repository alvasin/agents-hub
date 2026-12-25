import { join } from 'node:path'
import type { AgentAdapter } from './agent-adapter'
import {
  composeInstructions,
  instructionEntries,
  sharedSkillsNotices,
  skillLinkEntries,
} from './agent-files'
import { agentsSharedAdapter } from './agents-shared'
import { claudeCodeAdapter } from './claude-code'
import { opencodeMcp } from './opencode-mcp'

export const opencodeAdapter: AgentAdapter = {
  id: 'opencode',
  defaultHome: '~/.config/opencode',
  readsSkillsOf: [agentsSharedAdapter.id, claudeCodeAdapter.id],
  importLayout: { instructionsFile: 'AGENTS.md', skillsDir: 'skills' },
  mcp: opencodeMcp,
  desiredState: (context) => [
    ...instructionEntries(context, 'AGENTS.md', composeInstructions),
    ...skillLinkEntries(context, join(context.home, 'skills')),
  ],
  notices: (context) =>
    sharedSkillsNotices(context, 'OPENCODE_SKILLS_DUPLICATED', 'OpenCode', [
      agentsSharedAdapter,
      claudeCodeAdapter,
    ]),
}
