// Contract between the core and agent adapters. Adapters only describe what should be in the
// agent's home; the core compares it with the disk, builds a plan and applies it.

export interface AgentAdapter {
  id: string
  defaultHome: string
  // Environment variable the agent itself reads to relocate its home, e.g. CODEX_HOME.
  homeEnv?: string
  desiredState(context: TargetContext): DesiredEntry[]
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
}

export type DesiredEntry =
  { kind: 'file'; path: string; content: string } | { kind: 'link'; path: string; target: string }
