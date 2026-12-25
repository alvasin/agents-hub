import { z } from 'zod'
import { mcpServersSchema } from './mcp-schema'
import { pluginSelectorSchema, pluginsSchema } from './plugins-schema'

const nameSchema = z.string().min(1)

// Passed to git as arguments: a leading "-" would be read as an option such as --upload-pack.
const gitArgumentSchema = z
  .string()
  .min(1)
  .refine((value) => !value.startsWith('-'), 'must not start with "-"')

const sourceOptions = {
  ref: gitArgumentSchema.optional(),
  path: z.string().min(1).optional(),
  skills: z.array(nameSchema).optional(),
}

// A GitHub shorthand or any URL git can fetch (GitLab, your own server, a local path).
const remoteSourceSchema = z.union([
  z.strictObject({
    github: z.string().regex(/^[\w.-]+\/[\w.-]+$/, 'expected "owner/repo"'),
    ...sourceOptions,
  }),
  z.strictObject({ git: gitArgumentSchema, ...sourceOptions }),
])

const skillSelectorSchema = z.union([
  z.literal('*'),
  z.array(nameSchema),
  z.strictObject({ exclude: z.array(nameSchema) }),
])

const workspaceSchema = z.strictObject({
  instructions: z.array(z.string().min(1)).default([]),
  skills: skillSelectorSchema.default('*'),
  // Unlike skills, nothing by default: a work profile must not get personal plugins by accident.
  plugins: pluginSelectorSchema.default([]),
})

// Machine-specific settings such as a custom home belong to the local file only.
const sharedTargetSchema = z.strictObject({
  id: nameSchema.optional(),
  agent: nameSchema,
  workspace: nameSchema,
  options: z.record(z.string(), z.unknown()).optional(),
})

const localTargetSchema = sharedTargetSchema.extend({
  home: z.string().min(1).optional(),
})

export const sharedConfigSchema = z.strictObject({
  version: z.literal(1),
  sources: z
    .strictObject({
      local: z.array(z.string().min(1)).default(['skills']),
      remote: z.array(remoteSourceSchema).default([]),
      // Skills shipped with agents-hub itself, such as "agents-hub".
      builtin: z.array(nameSchema).default([]),
    })
    .default({ local: ['skills'], remote: [], builtin: [] }),
  plugins: pluginsSchema.optional(),
  workspaces: z.record(nameSchema, workspaceSchema),
  targets: z.array(sharedTargetSchema).default([]),
  sync: z
    .strictObject({
      // Git hooks and agent hooks call sync on their own unless this is off.
      auto: z.boolean().default(true),
      // Skills installed into one agent go to the hub and from there to every agent.
      collect: z.boolean().default(true),
    })
    .default({ auto: true, collect: true }),
})

export const localConfigSchema = z.strictObject({
  targets: z.array(localTargetSchema).default([]),
  // Only here: a server often comes with a token, and this file is not committed.
  mcp: mcpServersSchema.default({}),
})

export type SharedConfig = z.infer<typeof sharedConfigSchema>
export type LocalConfig = z.infer<typeof localConfigSchema>
export type RemoteSource = z.infer<typeof remoteSourceSchema>
export type SkillSelector = z.infer<typeof skillSelectorSchema>
export type Workspace = z.infer<typeof workspaceSchema>
export type LocalTarget = z.infer<typeof localTargetSchema>
