import { z } from 'zod'
import type { McpServer } from '../../adapters/shared/mcp-support'

// Names that agents keep for themselves: a server called so is ignored or breaks their config.
const RESERVED_NAMES = ['workspace', 'computer-use', 'claude-in-chrome', 'servers', 'timeout']

// The narrowest set of the agents: the name becomes a part of tool names. A leading "-" would
// also be read as an option by an agent's command.
const serverNameSchema = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9-]*$/, 'use latin letters, digits and "-"')
  .refine((name) => !RESERVED_NAMES.includes(name), 'this name is reserved by an agent')

// Agents have other forms too, such as ${NAME:-default}, but not the same ones.
const textSchema = z.string().refine(
  (text) => !text.replace(/\$\{[A-Za-z_]\w*\}/g, '').includes('${'),
  // biome-ignore lint/suspicious/noTemplateCurlyInString: shown to the user as it is
  'write a variable as ${NAME}',
)

const filledTextSchema = textSchema.min(1)

const serverSchema = z
  .strictObject({
    command: filledTextSchema.optional(),
    args: z.array(textSchema).optional(),
    env: z.record(z.string().regex(/^[^=\s]+$/), textSchema).optional(),
    url: filledTextSchema.optional(),
    type: z.enum(['http', 'sse']).optional(),
    headers: z.record(z.string().regex(/^[\w-]+$/), textSchema).optional(),
  })
  .transform((server, context): McpServer => {
    const { command, args, env, url, type, headers } = server

    const hasRemoteFields = url !== undefined || type !== undefined || headers !== undefined
    if (command !== undefined && !hasRemoteFields) {
      return { kind: 'stdio', command, args: args ?? [], env: env ?? {} }
    }

    const hasLocalFields = command !== undefined || args !== undefined || env !== undefined
    if (url !== undefined && !hasLocalFields) {
      return { kind: 'remote', transport: type ?? 'http', url, headers: headers ?? {} }
    }

    context.addIssue({
      code: 'custom',
      message:
        'expected either "command" with "args" and "env", or "url" with "type" and "headers"',
    })

    return z.NEVER
  })

export const mcpServersSchema = z.record(serverNameSchema, serverSchema)
