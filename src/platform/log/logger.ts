export type LogLevel = 'debug' | 'info' | 'warn' | 'error'

export interface LogRecord {
  time: Date
  level: LogLevel
  scope: string
  message: string
}

export type LogSink = (record: LogRecord) => void

export interface Logger {
  debug(message: string): void
  info(message: string): void
  warn(message: string): void
  error(message: string): void
  child(scope: string): Logger
}

export interface LoggerOptions {
  scope: string
  sinks: LogSink[]
  now?: () => Date
}

export function createLogger(options: LoggerOptions): Logger {
  const now = options.now ?? (() => new Date())

  function write(level: LogLevel, message: string): void {
    const record: LogRecord = { time: now(), level, scope: options.scope, message }
    for (const sink of options.sinks) {
      sink(record)
    }
  }

  return {
    debug: (message) => write('debug', message),
    info: (message) => write('info', message),
    warn: (message) => write('warn', message),
    error: (message) => write('error', message),
    child: (scope) => createLogger({ ...options, scope }),
  }
}

export function formatLogRecord(record: LogRecord): string {
  const timeWithoutMilliseconds = record.time.toISOString().slice(0, 19)
  const level = record.level.toUpperCase()

  return `${timeWithoutMilliseconds}Z ${level} ${record.scope}: ${record.message}`
}

export function createMemorySink(): { sink: LogSink; records: LogRecord[] } {
  const records: LogRecord[] = []
  const sink: LogSink = (record) => {
    records.push(record)
  }

  return { sink, records }
}
