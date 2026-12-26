import type { KeptOutReason } from '../skills/kept-out'
import type { UnavailableSource } from '../sources/restore-sources'
import type { SectionConflict } from './instruction-sections'

export interface ItemBase {
  targetId: string
  home: string
  workspace: string
  // The file or folder in the agent home that the next sync replaces.
  original: string
  // False when the hub already has the same content: nothing is copied.
  isNew: boolean
}

export interface InstructionsItem extends ItemBase {
  kind: 'instructions'
  // Without the sections the hub already has.
  text: string
  repeatedSections: number
  // Sections whose heading is in the hub with a different text; both texts stay.
  sectionConflicts: SectionConflict[]
  // Relative to the hub, with forward slashes, as written in the config.
  destination: string
}

export interface SkillItem extends ItemBase {
  kind: 'skill'
  name: string
  destination: string
  // The user chose this version over the hub's: the hub's goes to backups first.
  replacesHubVersion: boolean
}

export type ImportItem = InstructionsItem | SkillItem

export type ImportSkipReason =
  'name-conflict' | 'agents-differ' | 'file-exists' | 'broken-link' | KeptOutReason

export interface ImportSkip {
  targetId: string
  path: string
  reason: ImportSkipReason
}

// Whose version of a skill every agent gets when the versions differ.
export type KeptVersion = { kind: 'hub' } | { kind: 'agent'; targetId: string }

export interface SkillVersion {
  kept: KeptVersion
  path: string
  // Agents with exactly this content; empty when only the hub has it.
  targetIds: string[]
}

export interface VersionConflict {
  name: string
  versions: SkillVersion[]
}

export interface ImportPlan {
  items: ImportItem[]
  skipped: ImportSkip[]
  // Skills with different content under one name and no version chosen yet.
  conflicts: VersionConflict[]
}

export interface ImportResult extends ImportPlan {
  // Their skills are unknown, so an agent's copy of one passes for a new skill, as in a sync.
  unavailableSources: UnavailableSource[]
}
