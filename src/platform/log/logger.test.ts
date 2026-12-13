import { describe, expect, it } from 'vitest'
import { createLogger, createMemorySink, formatLogRecord } from './logger'

const fixedTime = new Date('2026-12-13T20:15:02.345Z')

describe('logger', () => {
  it('formats a record as one readable line', () => {
    const line = formatLogRecord({
      time: fixedTime,
      level: 'info',
      scope: 'sync',
      message: 'link created',
    })

    expect(line).toBe('2026-12-13T20:15:02Z INFO sync: link created')
  })

  it('sends records with the child scope to every sink', () => {
    const first = createMemorySink()
    const second = createMemorySink()
    const logger = createLogger({
      scope: 'cli',
      sinks: [first.sink, second.sink],
      now: () => fixedTime,
    })

    logger.child('sync').warn('foreign folder skipped')

    const expected = [
      { time: fixedTime, level: 'warn', scope: 'sync', message: 'foreign folder skipped' },
    ]
    expect(first.records).toEqual(expected)
    expect(second.records).toEqual(expected)
  })
})
