import type { z } from 'zod'
import { HubError } from '../platform/errors'
import type { TargetContext } from './agent-adapter'

export function parseAdapterOptions<Schema extends z.ZodType>(
  schema: Schema,
  context: TargetContext,
): z.infer<Schema> {
  const parsed = schema.safeParse(context.options)
  if (parsed.success) {
    return parsed.data
  }

  const issues = parsed.error.issues.map((issue) => {
    const path = issue.path.join('.')
    return `${path}: ${issue.message}`
  })

  throw new HubError(
    'ADAPTER_OPTIONS_INVALID',
    `Invalid options of target "${context.targetId}": ${issues.join('; ')}`,
    { targetId: context.targetId, issues },
  )
}
