import type { ToolCommand } from '../../core/autosync/run-sync-process'

// How this very process was started, so that another one can be started the same way.
export function getOwnCommand(): ToolCommand {
  const script = process.argv.slice(1, 2)

  return { program: process.execPath, args: [...process.execArgv, ...script] }
}
