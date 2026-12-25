import { join } from 'node:path'
import type { AgentAdapter, DesiredEntry, TargetContext } from '../agent-adapter'
import { importInstructions, instructionEntries, skillLinkEntries } from '../shared/agent-files'
import { claudeCodeMcp } from './claude-code-mcp'
import { claudeCodePlugins } from './claude-code-plugins'

// No hub path in the command: Claude Code runs it through Git Bash, PowerShell or sh, and each
// quotes differently. The CLI finds the hub saved by init. The exec form ("args") cannot
// start the agents-hub.cmd shim that npm installs on Windows, so the shell form is used.
const SYNC_COMMAND = 'agents-hub sync --auto --quiet --reload-skills'

export const claudeCodeAdapter: AgentAdapter = {
  id: 'claude-code',
  defaultHome: '~/.claude',
  homeEnv: 'CLAUDE_CONFIG_DIR',
  // The desktop app syncs claude.ai skills (pdf, docx, ...) into skills/synced/<account>.
  importLayout: {
    instructionsFile: 'CLAUDE.md',
    skillsDir: 'skills',
    agentSkillsDirs: ['skills/synced'],
  },
  mcp: claudeCodeMcp,
  plugins: claudeCodePlugins,
  desiredState: (context) => [
    ...instructionEntries(context, 'CLAUDE.md', importInstructions),
    ...skillLinkEntries(context, join(context.home, 'skills')),
    ...sessionStartHook(context),
  ],
}

// --quiet matters: whatever the hook prints is added to the session context.
// --reload-skills: Claude Code scans skills before SessionStart hooks finish, so it must be
// told to scan again, or skills changed by this sync are missing until the next session.
function sessionStartHook(context: TargetContext): DesiredEntry[] {
  if (!context.isAutoSync) {
    return []
  }

  return [
    {
      kind: 'json-item',
      path: join(context.home, 'settings.json'),
      listPath: ['hooks', 'SessionStart'],
      marker: SYNC_COMMAND,
      item: { matcher: 'startup', hooks: [{ type: 'command', command: SYNC_COMMAND }] },
    },
  ]
}
