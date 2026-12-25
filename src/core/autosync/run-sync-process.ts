import { z } from 'zod'
import { runToExit } from '../../platform/run-process'

// How to start this very tool: the program and the arguments before the command name.
export interface ToolCommand {
  program: string
  args: string[]
}

export type SyncRun =
  | { kind: 'done'; changeCount: number; collected: string[]; waiting: string[] }
  | { kind: 'busy' }
  | { kind: 'failed'; message: string }

// An automatic sync never goes online, so a longer one hangs.
const RUN_TIME_LIMIT_MS = 5 * 60 * 1_000

const namedSchema = z.object({ name: z.string() })

const reportSchema = z.object({
  targets: z.array(
    z.object({
      collected: z.array(namedSchema).default([]),
      waiting: z.array(namedSchema).default([]),
      result: z
        .object({
          done: z.array(z.unknown()),
          failures: z.array(z.object({ path: z.string(), error: z.string() })),
        })
        .optional(),
      // Only an agent that could not be synced at all has these two.
      targetId: z.string().optional(),
      error: z.object({ message: z.string() }).optional(),
    }),
  ),
})

const errorSchema = z.object({ error: z.object({ code: z.string(), message: z.string() }) })

// A separate process: its memory goes away with it, and after an update of the tool the next
// run is already the new version.
export async function runSyncProcess(
  tool: ToolCommand,
  hubDir: string,
  timeLimitMs = RUN_TIME_LIMIT_MS,
): Promise<SyncRun> {
  const args = [...tool.args, '--hub', hubDir, 'sync', '--auto', '--quiet', '--json']
  const result = await runToExit(tool.program, args, timeLimitMs)
  if (result.isTimedOut) {
    return { kind: 'failed', message: `sync did not finish in ${timeLimitMs / 1_000} seconds` }
  }

  return readReport(result.stdout, result.stderr)
}

function readReport(stdout: string, stderr: string): SyncRun {
  const output = parseJson(stdout)

  const failed = errorSchema.safeParse(output)
  if (failed.success) {
    const { code, message } = failed.data.error

    return code === 'LOCK_BUSY' ? { kind: 'busy' } : { kind: 'failed', message }
  }

  const report = reportSchema.safeParse(output)
  if (!report.success) {
    return { kind: 'failed', message: stderr.trim() || 'sync ended without a report' }
  }

  const { targets } = report.data
  const failedTarget = targets.find((target) => target.error !== undefined)
  if (failedTarget?.error !== undefined) {
    return { kind: 'failed', message: `${failedTarget.targetId}: ${failedTarget.error.message}` }
  }

  const [failure] = targets.flatMap((target) => target.result?.failures ?? [])
  if (failure !== undefined) {
    return { kind: 'failed', message: `${failure.path}: ${failure.error}` }
  }

  return {
    kind: 'done',
    changeCount: targets.flatMap((target) => target.result?.done ?? []).length,
    collected: targets.flatMap((target) => target.collected).map((skill) => skill.name),
    waiting: targets.flatMap((target) => target.waiting).map((skill) => skill.name),
  }
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}
