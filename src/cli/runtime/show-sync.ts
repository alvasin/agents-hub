import type { SyncAfterChange } from '../../core/sync/sync-after-change'
import type { HubError } from '../../platform/errors'
import { describeFailedSync, renderSync } from '../output/sync-output'
import type { CliIo } from './cli-io'
import { showSummary } from './feedback'
import type { GlobalOptions } from './global-options'

// Shows what the command itself changed also when the sync after it failed.
export function showSync(
  io: CliIo,
  options: GlobalOptions,
  sync: SyncAfterChange,
  title: string,
  changes: string[] = [],
): void {
  if (sync.kind === 'failed') {
    showSummary(io, options, changes, title)
    showFailedSync(io, sync.error)
    return
  }

  showSummary(io, options, [...changes, ...renderSync(sync.targets, io.theme)], title)
}

export function showFailedSync(io: CliIo, error: HubError): void {
  io.stderr(`${io.theme.error('error:')} ${describeFailedSync(error)}`)
}
