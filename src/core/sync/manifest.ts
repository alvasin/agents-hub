import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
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
])

const manifestTargetSchema = z.strictObject({
  home: z.string(),
  entries: z.array(manifestEntrySchema),
})

const manifestSchema = z.strictObject({
  version: z.literal(1),
  targets: z.record(z.string(), manifestTargetSchema),
})

export type ManifestEntry = z.infer<typeof manifestEntrySchema>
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

function ignoreMissing(error: NodeJS.ErrnoException): undefined {
  if (error.code === 'ENOENT') {
    return undefined
  }

  throw error
}
