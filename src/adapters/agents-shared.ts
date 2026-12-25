import { join } from 'node:path'
import type { AgentAdapter } from './agent-adapter'
import { skillLinkEntries } from './shared/agent-files'

// ~/.agents/skills is the cross-agent skills folder: Codex, Gemini, Cursor, Copilot and others
// read it. It gets a target of its own instead of being written by the codex adapter because:
// - it lies outside every agent home, and the core writes only inside the target's home;
// - several Codex profiles may share it, and two targets owning one folder would fight over
//   their manifest entries.
// So a Codex target with `skillsLocation: shared` leaves skills out, and this target links them.
// It is opt-in: with Codex in the default `home` mode the same skills would show up twice.
// Instructions are ignored: no agent reads an instructions file from ~/.agents.
export const agentsSharedAdapter: AgentAdapter = {
  id: 'agents-shared',
  defaultHome: '~/.agents',
  isOptIn: true,
  importLayout: { skillsDir: 'skills' },
  desiredState: (context) => skillLinkEntries(context, join(context.home, 'skills')),
}
