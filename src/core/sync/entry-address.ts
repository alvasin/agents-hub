import type { DesiredEntry } from '../../adapters/agent-adapter'
import type { OsAdapter } from '../../platform/os/os-adapter'
import type { ManifestEntry } from './manifest'

// One file can hold several items or servers of ours, so inside a file an entry is found by its
// marker or name too.
export function isSameAddress(
  first: ManifestEntry,
  second: ManifestEntry | DesiredEntry,
  isSamePath: OsAdapter['isSamePath'],
): boolean {
  if (!isSamePath(first.path, second.path)) {
    return false
  }
  if (first.kind === 'mcp-server' && second.kind === 'mcp-server') {
    return first.name === second.name
  }
  if (first.kind === 'mcp-server' || second.kind === 'mcp-server') {
    return false
  }
  if (first.kind === 'json-item' && second.kind === 'json-item') {
    return first.marker === second.marker
  }

  return true
}
