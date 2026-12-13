import { readdir, readFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { parse } from 'yaml'
import { z } from 'zod'
import { inspectPath } from '../../platform/links/inspect'
import type { Logger } from '../../platform/log/logger'

export const SKILL_FILE = 'SKILL.md'
const MAX_SEARCH_DEPTH = 4

export type SkillOrigin = { kind: 'local' } | { kind: 'remote'; source: string }

export interface Skill {
  name: string
  dir: string
  origin: SkillOrigin
  description?: string
}

export interface SkillRoot {
  dir: string
  origin: SkillOrigin
}

// A skill is a folder with SKILL.md. Its subfolders are not searched further.
export async function findSkills(root: SkillRoot, logger: Logger): Promise<Skill[]> {
  const rootState = await inspectPath(root.dir)
  if (rootState.kind !== 'directory') {
    logger.warn(`skill folder ${root.dir} not found, skipped`)
    return []
  }

  const skills: Skill[] = []
  await searchFolder(root.dir, 0, root, skills, logger)
  logger.debug(`found ${skills.length} skills in ${root.dir}`)

  return skills
}

async function searchFolder(
  dir: string,
  depth: number,
  root: SkillRoot,
  skills: Skill[],
  logger: Logger,
): Promise<void> {
  const entries = await readdir(dir, { withFileTypes: true })
  const hasSkillFile = entries.some((entry) => entry.isFile() && entry.name === SKILL_FILE)
  const isRoot = depth === 0

  if (hasSkillFile && !isRoot) {
    skills.push(await readSkill(dir, root.origin, logger))
    return
  }

  if (depth >= MAX_SEARCH_DEPTH) {
    return
  }

  const subfolders = entries
    .filter((entry) => entry.isDirectory() && !isIgnoredFolder(entry.name))
    .map((entry) => entry.name)
    .sort()

  for (const name of subfolders) {
    await searchFolder(join(dir, name), depth + 1, root, skills, logger)
  }
}

function isIgnoredFolder(name: string): boolean {
  const isHidden = name.startsWith('.')
  const isArchived = name.startsWith('_')
  const isDependencies = name === 'node_modules'

  return isHidden || isArchived || isDependencies
}

async function readSkill(dir: string, origin: SkillOrigin, logger: Logger): Promise<Skill> {
  const name = basename(dir)
  const content = await readFile(join(dir, SKILL_FILE), 'utf8')
  const description = readDescription(content, dir, logger)

  return { name, dir, origin, description }
}

const FRONTMATTER_PATTERN = /^---\r?\n([\s\S]*?)\r?\n---/
const frontmatterSchema = z.looseObject({ description: z.string().optional() })

function readDescription(content: string, dir: string, logger: Logger): string | undefined {
  const frontmatter = FRONTMATTER_PATTERN.exec(content)?.[1]
  if (frontmatter === undefined) {
    return undefined
  }

  let data: unknown
  try {
    data = parse(frontmatter)
  } catch {
    logger.warn(`cannot read frontmatter of ${join(dir, SKILL_FILE)}, description skipped`)
    return undefined
  }

  const result = frontmatterSchema.safeParse(data)
  if (!result.success) {
    return undefined
  }

  return result.data.description
}
