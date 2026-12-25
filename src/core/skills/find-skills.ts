import { readdir, readFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { HubError } from '../../platform/errors'
import { inspectPath } from '../../platform/links/inspect'
import type { Logger } from '../../platform/log/logger'
import type { Skill, SkillFolder, SkillRoot } from './skill'
import { parseSkillFrontmatter } from './skill-frontmatter'

export const SKILL_FILE = 'SKILL.md'
const MAX_SEARCH_DEPTH = 4

// A skill is a folder with SKILL.md. Its subfolders are not searched further.
export async function findSkills(root: SkillRoot, logger: Logger): Promise<Skill[]> {
  const rootState = await inspectPath(root.dir)
  if (rootState.kind !== 'directory') {
    logger.warn(`skill folder ${root.dir} not found, skipped`)
    return []
  }

  const folders = await findSkillFolders(root.dir, logger)
  logger.debug(`found ${folders.length} skills in ${root.dir}`)

  return folders.map((folder) => ({ ...folder, origin: root.origin }))
}

// The folder must exist: callers decide whether a missing one deserves a warning.
export async function findSkillFolders(dir: string, logger: Logger): Promise<SkillFolder[]> {
  const folders: SkillFolder[] = []
  await searchFolder(dir, 0, folders, logger)

  return folders
}

async function searchFolder(
  dir: string,
  depth: number,
  skills: SkillFolder[],
  logger: Logger,
): Promise<void> {
  const entries = await readdir(dir, { withFileTypes: true }).catch((error: unknown) => {
    throw skillFolderUnreadable(dir, error)
  })
  const hasSkillFile = entries.some((entry) => entry.isFile() && entry.name === SKILL_FILE)
  const isRoot = depth === 0

  if (hasSkillFile && !isRoot) {
    skills.push(await readSkill(dir, logger))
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
    await searchFolder(join(dir, name), depth + 1, skills, logger)
  }
}

function isIgnoredFolder(name: string): boolean {
  const isHidden = name.startsWith('.')
  const isArchived = name.startsWith('_')
  const isDependencies = name === 'node_modules'

  return isHidden || isArchived || isDependencies
}

async function readSkill(dir: string, logger: Logger): Promise<SkillFolder> {
  const name = basename(dir)
  let content: string
  try {
    content = await readFile(join(dir, SKILL_FILE), 'utf8')
  } catch (error) {
    // Still a skill: if it were left out, the next sync would remove its links.
    logger.warn(`cannot read ${join(dir, SKILL_FILE)}, description skipped: ${String(error)}`)
    return { name, dir }
  }

  return { name, dir, description: readDescription(content, dir, logger) }
}

function readDescription(content: string, dir: string, logger: Logger): string | undefined {
  try {
    return parseSkillFrontmatter(content)?.description
  } catch {
    logger.warn(`cannot read frontmatter of ${join(dir, SKILL_FILE)}, description skipped`)
    return undefined
  }
}

// Skipping the folder would look as if its skills were deleted, and sync would unlink them.
function skillFolderUnreadable(dir: string, error: unknown): HubError {
  return new HubError(
    'SKILL_FOLDER_UNREADABLE',
    `Cannot read the folder ${dir}, so its skills are unknown: ${String(error)}`,
    { path: dir },
  )
}
