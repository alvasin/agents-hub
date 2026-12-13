import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { useTempDir } from '../../testing/temp-dir'
import { createFileSink, removeOldLogFiles } from './file-sink'
import { createLogger } from './logger'

const tempDir = useTempDir('log')

describe('file sink', () => {
  it('appends lines to a daily file and creates the folder', () => {
    const logDir = join(tempDir(), '.hub', 'logs')
    const logger = createLogger({
      scope: 'sync',
      sinks: [createFileSink(logDir)],
      now: () => new Date('2026-12-13T08:00:00Z'),
    })

    logger.info('started')
    logger.error('failed')

    const content = readFileSync(join(logDir, '2026-12-13.log'), 'utf8')
    expect(content).toBe(
      '2026-12-13T08:00:00Z INFO sync: started\n2026-12-13T08:00:00Z ERROR sync: failed\n',
    )
  })

  it('removes only log files older than the kept days', () => {
    for (const name of ['2026-11-29.log', '2026-11-30.log', '2026-12-13.log', 'notes.txt']) {
      writeFileSync(join(tempDir(), name), '')
    }

    const removed = removeOldLogFiles(tempDir(), 14, new Date('2026-12-13T12:00:00Z'))

    expect(removed).toEqual(['2026-11-29.log'])
    expect(readdirSync(tempDir()).sort()).toEqual(['2026-11-30.log', '2026-12-13.log', 'notes.txt'])
  })

  it('does nothing when the log folder does not exist yet', () => {
    expect(removeOldLogFiles(join(tempDir(), 'missing'), 14, new Date())).toEqual([])
  })
})
