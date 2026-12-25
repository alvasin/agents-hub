// Contract between the core and agent adapters. Adapters only describe what should be in the
// agent's home; the core compares it with the disk, builds a plan and applies it.

import type { McpSupport } from './shared/mcp-support'
import type { PluginSupport } from './shared/plugin-support'

export interface AgentAdapter {
  id: string
  defaultHome: string
  // Environment variable the agent itself reads to relocate its home, e.g. CODEX_HOME.
  homeEnv?: string
  // Opt-in adapters are never added by init: their target changes what other agents see.
  isOptIn?: boolean
  // Agents whose skills folder this one reads too, by adapter id.
  readsSkillsOf?: string[]
  // Where import looks for what the user already has, relative to the home.
  importLayout: ImportLayout
  // Absent while the hub cannot give this agent MCP servers.
  mcp?: McpSupport
  // Absent while the hub cannot install plugins into this agent.
  plugins?: PluginSupport
  desiredState(context: TargetContext): DesiredEntry[]
  // Setup advice for doctor; the core stays unaware of agent-specific rules.
  notices?(context: TargetContext): AdapterNotice[]
}

export interface ImportLayout {
  instructionsFile?: string
  skillsDir: string
  // Folders, relative to the home, where the agent keeps skills it ships or syncs itself.
  // The hub only lists them: it never imports, replaces or deletes them.
  agentSkillsDirs?: string[]
}

export interface AdapterNotice {
  // Stable for --json.
  code: string
  message: string
}

// Kept minimal so adapters do not depend on core types.
export interface TargetSkill {
  name: string
  dir: string
}

// The core reads the files, so an adapter can either point to them or embed their text.
export interface InstructionFile {
  path: string
  content: string
}

export interface TargetContext {
  targetId: string
  home: string
  instructions: InstructionFile[]
  skills: TargetSkill[]
  options: Record<string, unknown>
  // Agents of every target in the config, for rules that span targets.
  configuredAgents: string[]
  // Whether autosync is on for this computer: agent hooks that run sync exist only while it is on.
  isAutoSync: boolean
}

export type DesiredEntry =
  | { kind: 'file'; path: string; content: string }
  | { kind: 'link'; path: string; target: string }
  | JsonItemEntry

// One item inside a JSON file that the user owns, e.g. a hook in settings.json. The item is
// ours when one of its string values equals the marker; the rest of the file is not touched.
export interface JsonItemEntry {
  kind: 'json-item'
  path: string
  // Keys from the root to the array that holds the item.
  listPath: string[]
  marker: string
  item: unknown
}
