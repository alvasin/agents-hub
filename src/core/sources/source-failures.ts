import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import type { HubError } from '../../platform/errors'
import { ignoreMissing } from '../../platform/ignore-missing'
import { writeFileAtomic } from '../../platform/write-file-atomic'
import { SOURCE_UNAVAILABLE, sourceUnavailable } from './source-errors'

export const SOURCE_FAILURES_FILE = join('.hub', 'source-failures.json')

// Source id -> why it could not be reached the last time.
const failuresSchema = z.record(z.string(), z.string())

// Source id -> its error, or undefined when the source answered.
export type SourceChecks = Map<string, HubError | undefined>

// Commands that work offline learn from here that a source with a good copy does not answer.
export async function readSourceFailures(hubDir: string): Promise<Map<string, HubError>> {
  const reasons = await readReasons(hubDir)

  return new Map(Object.entries(reasons).map(([id, reason]) => [id, sourceUnavailable(id, reason)]))
}

export async function saveSourceChecks(hubDir: string, checks: SourceChecks): Promise<void> {
  const before = await readReasons(hubDir)
  const after = { ...before }

  for (const [id, error] of checks) {
    if (error === undefined) {
      delete after[id]
    } else if (error.code === SOURCE_UNAVAILABLE) {
      after[id] = String(error.details.reason)
    }
  }

  if (JSON.stringify(after) !== JSON.stringify(before)) {
    const text = `${JSON.stringify(after, null, 2)}\n`
    await writeFileAtomic(join(hubDir, SOURCE_FAILURES_FILE), text)
  }
}

export async function forgetSourceFailure(hubDir: string, id: string): Promise<void> {
  await saveSourceChecks(hubDir, new Map([[id, undefined]]))
}

// Only a note for the user: a broken file is the same as none, and the next check rewrites it.
async function readReasons(hubDir: string): Promise<Record<string, string>> {
  const text = await readFile(join(hubDir, SOURCE_FAILURES_FILE), 'utf8').catch(ignoreMissing)
  if (text === undefined) {
    return {}
  }

  try {
    return failuresSchema.parse(JSON.parse(text))
  } catch {
    return {}
  }
}
