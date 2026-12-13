import { appendFileSync, existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { formatLogRecord, type LogSink } from './logger'

const LOG_FILE_PATTERN = /^(\d{4}-\d{2}-\d{2})\.log$/
const DAY_IN_MS = 24 * 60 * 60 * 1000

export function getLogFileName(date: Date): string {
  const day = date.toISOString().slice(0, 10)
  return `${day}.log`
}

// Writes synchronously so the log survives a crash in the middle of a command.
export function createFileSink(logDir: string): LogSink {
  let isDirReady = false

  return (record) => {
    if (!isDirReady) {
      mkdirSync(logDir, { recursive: true })
      isDirReady = true
    }

    const filePath = join(logDir, getLogFileName(record.time))
    appendFileSync(filePath, `${formatLogRecord(record)}\n`)
  }
}

export function removeOldLogFiles(logDir: string, keepDays: number, now: Date): string[] {
  const oldestKeptDay = getLogFileName(new Date(now.getTime() - (keepDays - 1) * DAY_IN_MS))
  const removedFiles: string[] = []
  if (!existsSync(logDir)) {
    return removedFiles
  }

  for (const fileName of readdirSync(logDir)) {
    const isLogFile = LOG_FILE_PATTERN.test(fileName)
    const isTooOld = fileName < oldestKeptDay
    if (isLogFile && isTooOld) {
      rmSync(join(logDir, fileName))
      removedFiles.push(fileName)
    }
  }

  return removedFiles
}
