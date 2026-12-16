import { parse } from 'yaml'
import { z } from 'zod'

const FRONTMATTER_PATTERN = /^---\r?\n([\s\S]*?)\r?\n---/
const frontmatterSchema = z.looseObject({
  name: z.string().optional(),
  description: z.string().optional(),
})

export function parseSkillFrontmatter(
  content: string,
): z.infer<typeof frontmatterSchema> | undefined {
  const frontmatter = FRONTMATTER_PATTERN.exec(content)?.[1]
  if (frontmatter === undefined) {
    return undefined
  }

  const result = frontmatterSchema.safeParse(parse(frontmatter))
  return result.success ? result.data : undefined
}
