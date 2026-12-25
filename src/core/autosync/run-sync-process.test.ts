import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { useTempDir } from '../../testing/temp-dir'
import { runSyncProcess } from './run-sync-process'

const tempDir = useTempDir('sync-process')

// A stand-in for the tool: the real one is covered by the end-to-end tests.
function runScript(code: string, timeLimitMs?: number) {
  const script = join(tempDir(), 'tool.cjs')
  writeFileSync(script, code)

  return runSyncProcess({ program: process.execPath, args: [script] }, tempDir(), timeLimitMs)
}

function printing(output: unknown, exitCode = 0): string {
  return `console.log(${JSON.stringify(JSON.stringify(output))}); process.exitCode = ${exitCode}`
}

describe('runSyncProcess', () => {
  it('reads what sync changed, collected and left for later', async () => {
    const run = await runScript(
      printing({
        targets: [
          { kind: 'home-missing', targetId: 'codex' },
          {
            kind: 'applied',
            collected: [{ name: 'pdf' }],
            waiting: [{ name: 'seo' }],
            result: { done: [{ op: 'create' }], failures: [] },
          },
        ],
      }),
    )

    expect(run).toEqual({ kind: 'done', changeCount: 1, collected: ['pdf'], waiting: ['seo'] })
  })

  it('tells a busy hub from a failure', async () => {
    const busy = await runScript(printing({ error: { code: 'LOCK_BUSY', message: 'busy' } }, 1))
    const invalid = await runScript(
      printing({ error: { code: 'CONFIG_INVALID', message: 'bad config' } }, 1),
    )

    expect(busy).toEqual({ kind: 'busy' })
    expect(invalid).toEqual({ kind: 'failed', message: 'bad config' })
  })

  it('reports an agent that could not be synced', async () => {
    const run = await runScript(
      printing(
        {
          targets: [
            { kind: 'applied', result: { done: [], failures: [] } },
            { kind: 'failed', targetId: 'codex', error: { code: 'CODE', message: 'no file' } },
          ],
        },
        1,
      ),
    )

    expect(run).toEqual({ kind: 'failed', message: 'codex: no file' })
  })

  it('reports a crash and a tool that is gone', async () => {
    const crashed = await runScript('throw new Error("boom")')
    const missing = await runSyncProcess(
      { program: join(tempDir(), 'missing'), args: [] },
      tempDir(),
    )

    expect(crashed).toMatchObject({ kind: 'failed', message: expect.stringContaining('boom') })
    expect(missing.kind).toBe('failed')
  })

  it('kills a sync that hangs', async () => {
    const pidFile = join(tempDir(), 'pid')
    const run = await runScript(
      `require('fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setInterval(() => {}, 1000)`,
      1_500,
    )

    expect(run).toEqual({ kind: 'failed', message: 'sync did not finish in 1.5 seconds' })
    expect(existsSync(pidFile)).toBe(true)
    const pid = Number(readFileSync(pidFile, 'utf8'))
    expect(() => process.kill(pid, 0)).toThrow()
  })
})
