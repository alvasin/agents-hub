import type { DesiredEntry } from '../../adapters/agent-adapter'
import type { ManifestEntry, McpServerRecord } from '../state/manifest'
import type {
  ConflictKind,
  EntryState,
  LeftoverKind,
  Placement,
  PlacementKind,
} from './entry-state'

export interface PlacementOperation {
  op: 'create' | 'update' | 'keep'
  entry: DesiredEntry | McpServerRecord
  // A foreign file is saved to backups before it is replaced.
  backup: boolean
}

export interface CleanupOperation {
  op: 'remove' | 'forget'
  entry: ManifestEntry
}

// The reason is a stable code for --json and status; the CLI turns it into text.
export interface SkipOperation {
  op: 'skip'
  path: string
  // Set when only this MCP server inside the file is skipped.
  server?: string
  reason: ConflictKind
}

export type Operation = PlacementOperation | CleanupOperation | SkipOperation

const PLACEMENT_ACTIONS = {
  missing: { op: 'create', backup: false },
  'ours-actual': { op: 'keep', backup: false },
  'ours-outdated': { op: 'update', backup: false },
  'ours-broken': { op: 'update', backup: false },
  // Retried as a link on every sync, which also refreshes an outdated copy.
  'ours-copy': { op: 'update', backup: false },
  'foreign-file': { op: 'update', backup: true },
  adopted: { op: 'update', backup: true },
} satisfies Record<PlacementKind, Pick<PlacementOperation, 'op' | 'backup'>>

const LEFTOVER_ACTIONS = {
  obsolete: 'remove',
  // Already gone from disk, only the manifest entry is dropped.
  gone: 'forget',
  released: 'forget',
} satisfies Record<LeftoverKind, CleanupOperation['op']>

export function toOperation(state: EntryState): Operation {
  switch (state.group) {
    case 'placement':
      return toPlacementOperation(state)
    case 'conflict':
      return { op: 'skip', path: state.path, reason: state.kind }
    case 'leftover':
      return { op: LEFTOVER_ACTIONS[state.kind], entry: state.recorded }
  }
}

function toPlacementOperation(state: Placement): PlacementOperation {
  const action = PLACEMENT_ACTIONS[state.kind]

  return { op: action.op, entry: state.desired, backup: action.backup }
}
