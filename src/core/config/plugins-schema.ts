import { z } from 'zod'

// These values become arguments of the agents' programs, so none may start with "-".
const NAME = '[A-Za-z0-9][A-Za-z0-9._-]*'

const marketplaceNameSchema = z
  .string()
  .regex(new RegExp(`^${NAME}$`), 'use latin letters, digits, ".", "_" and "-"')

export const pluginIdSchema = z
  .string()
  .regex(new RegExp(`^${NAME}@${NAME}$`), 'expected "plugin@marketplace"')

const githubSchema = z
  .string()
  .regex(/^[A-Za-z0-9][\w-]*\/(?!\.{1,2}$)[\w.-]+$/, 'expected "owner/repo"')

// Claude Code takes an https address without ".git" for a JSON file. No sign-in data in an https
// address: this file is committed.
const gitUrlSchema = z
  .string()
  .regex(
    /^(https:\/\/|ssh:\/\/(\w[\w.-]*@)?|git@)[A-Za-z0-9][\w.-]*(:\d+)?[/:][\w./~+-]+\.git$/,
    'expected an https or ssh address of a git repository that ends with ".git", without a password',
  )

// The source as the agents take it: "owner/repo" or a URL.
const marketplaceSchema = z.union([
  z.strictObject({ github: githubSchema }).transform(({ github }) => github),
  z.strictObject({ git: gitUrlSchema }).transform(({ git }) => git),
])

export const pluginsSchema = z.strictObject({
  // The name is chosen by the author of the marketplace.
  marketplaces: z.record(marketplaceNameSchema, marketplaceSchema).default({}),
  install: z.array(pluginIdSchema).default([]),
})

export const pluginSelectorSchema = z.union([
  z.literal('*'),
  z.array(pluginIdSchema),
  z.strictObject({ exclude: z.array(pluginIdSchema) }),
])

export type PluginsConfig = z.infer<typeof pluginsSchema>
export type PluginSelector = z.infer<typeof pluginSelectorSchema>
