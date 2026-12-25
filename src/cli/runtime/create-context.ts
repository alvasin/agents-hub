import { join } from 'node:path'
import type { HubContext } from '../../core/context'
import { findHubDir } from '../../core/hub-location'
import { loadMachineSettings, type SettingsLookup } from '../../core/machine-settings'
import { createFileSink, removeOldLogFiles } from '../../platform/log/file-sink'
import { createLogger, type LogLevel, type LogSink } from '../../platform/log/logger'
import { getOsAdapter } from '../../platform/os/os-adapter'
import type { ColorRole } from '../output/theme'
import type { CliIo } from './cli-io'

export const LOGS_DIR = join('.hub', 'logs')
const KEPT_LOG_DAYS = 14

export interface GlobalOptions {
  hub?: string
  json?: boolean
  interactive?: boolean
  verbose?: boolean
  quiet?: boolean
}

const LEVEL_ORDER = { debug: 0, info: 1, warn: 2, error: 3 } satisfies Record<LogLevel, number>

const LEVEL_ROLE = {
  debug: 'muted',
  info: 'muted',
  warn: 'warning',
  error: 'error',
} satisfies Record<LogLevel, ColorRole>

// Machine settings and the hub path live in the tool's config folder, found the same way.
export function getMachineLookup(io: CliIo): SettingsLookup {
  return { environment: { homeDir: io.homeDir, env: io.env }, os: getOsAdapter() }
}

export async function createCliContext(options: GlobalOptions, io: CliIo): Promise<HubContext> {
  const { environment, os } = getMachineLookup(io)
  const settings = await loadMachineSettings({ environment, os })
  const terminalSink = createTerminalSink(io, getTerminalLevel(options, settings.isDebug))

  let hubDir: string
  try {
    hubDir = await findHubDir({ flag: options.hub, cwd: io.cwd, environment, os })
  } catch (error) {
    // Without a hub there is no hub log folder, so the tool's own config folder keeps the record.
    const toolLogger = createLogger({
      scope: 'cli',
      sinks: [createFileSink(join(os.getConfigDir(environment), 'logs'))],
    })
    toolLogger.error(String(error))
    throw error
  }

  const logDir = join(hubDir, LOGS_DIR)
  removeOldLogFiles(logDir, KEPT_LOG_DAYS, io.now())
  const logger = createLogger({ scope: 'cli', sinks: [createFileSink(logDir), terminalSink] })

  return { hubDir, environment, os, logger }
}

// The full story always goes to the log file; the terminal shows only what needs attention.
function getTerminalLevel(options: GlobalOptions, isDebug: boolean): LogLevel {
  const isDetailed = options.verbose === true || isDebug
  if (isDetailed) {
    return 'debug'
  }

  if (options.quiet === true) {
    return 'error'
  }

  return 'warn'
}

function createTerminalSink(io: CliIo, minLevel: LogLevel): LogSink {
  // One command may scan the same skills twice, and a repeated warning says nothing new.
  const shownWarnings = new Set<string>()

  return (record) => {
    const isShown = LEVEL_ORDER[record.level] >= LEVEL_ORDER[minLevel]
    if (!isShown) {
      return
    }

    if (record.level === 'warn') {
      if (shownWarnings.has(record.message)) {
        return
      }

      shownWarnings.add(record.message)
    }

    const level = io.theme[LEVEL_ROLE[record.level]](`${record.level}:`)
    io.stderr(`${level} ${record.message}`)
  }
}
