import { tmpdir } from 'node:os'
import type { HubContext } from '../core/context'
import type { Logger } from '../platform/log/logger'
import {
  createLogger,
  createMemorySink,
  type LogLevel,
  type LogRecord,
} from '../platform/log/logger'
import { getOsAdapter } from '../platform/os/os-adapter'

export interface TestLogger {
  logger: Logger
  records: LogRecord[]
  messages(level: LogLevel): string[]
}

export function createTestLogger(): TestLogger {
  const memory = createMemorySink()
  const logger = createLogger({ scope: 'test', sinks: [memory.sink] })

  return {
    logger,
    records: memory.records,
    messages: (level) =>
      memory.records.filter((record) => record.level === level).map((record) => record.message),
  }
}

export function createTestContext(hubDir: string, testLogger = createTestLogger()): HubContext {
  return {
    hubDir,
    environment: { homeDir: tmpdir(), env: {} },
    os: getOsAdapter(),
    logger: testLogger.logger,
  }
}
