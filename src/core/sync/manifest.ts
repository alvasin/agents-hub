import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { ignoreMissing } from '../../platform/ignore-missing'
import { writeFileAtomic } from '../../platform/write-file-atomic'
import { manifestInvalid } from './sync-errors'

export const MANIFEST_FILE = join('.hub', 'manifest.json')

// Hashes record what the hub wrote, so a later change on disk means the user edited it.
const manifestEntrySchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('file'), path: z.string(), hash: z.string() }),
  z.strictObject({ kind: z.literal('link'), path: z.string(), target: z.string() }),
  z.strictObject({
    kind: z.literal('copy'),
    path: z.string(),
    target: z.string(),
    hash: z.string(),
  }),
  // An original found by import. The next sync replaces it after a backup; it is never removed.
  z.strictObject({ kind: z.literal('adopted'), path: z.string() }),
  // Our item inside a user's JSON file; the file itself stays when the item goes.
  z.strictObject({
    kind: z.literal('json-item'),
    path: z.string(),
    listPath: z.array(z.string()).min(1),
    marker: z.string().min(1),
  }),
])

const manifestHomeSchema = z.strictObject({
  home: z.string(),
  entries: z.array(manifestEntrySchema),
})

// Entries of homes the target used before. Kept so doctor and eject can clean them up.
const manifestTargetSchema = manifestHomeSchema.extend({
  previous: z.array(manifestHomeSchema).optional(),
  // Skill folders the user chose to leave to the agent, so sync does not collect them.
  leftToAgent: z.array(z.string()).optional(),
})

const manifestSchema = z.strictObject({
  version: z.literal(1),
  targets: z.record(z.string(), manifestTargetSchema),
})

export type ManifestEntry = z.infer<typeof manifestEntrySchema>
export type ManifestHome = z.infer<typeof manifestHomeSchema>
export type ManifestTarget = z.infer<typeof manifestTargetSchema>
export type Manifest = z.infer<typeof manifestSchema>

export function createEmptyManifest(): Manifest {
  return { version: 1, targets: {} }
}

export async function readManifest(hubDir: string): Promise<Manifest> {
  const path = join(hubDir, MANIFEST_FILE)

  const text = await readFile(path, 'utf8').catch(ignoreMissing)
  if (text === undefined) {
    return createEmptyManifest()
  }

  let data: unknown
  try {
    data = JSON.parse(text)
  } catch (error) {
    throw manifestInvalid(path, String(error))
  }

  const result = manifestSchema.safeParse(data)
  if (!result.success) {
    throw manifestInvalid(path, z.prettifyError(result.error))
  }

  return result.data
}

export async function writeManifest(hubDir: string, manifest: Manifest): Promise<void> {
  const text = `${JSON.stringify(manifest, null, 2)}\n`

  await writeFileAtomic(join(hubDir, MANIFEST_FILE), text)
}
