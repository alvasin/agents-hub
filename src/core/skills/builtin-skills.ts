import { cp, mkdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { hashDirectory } from '../../platform/hash'
import { inspectPath } from '../../platform/links/inspect'
import type { Logger } from '../../platform/log/logger'
import { findPackageDir } from '../../platform/package-dir'
import type { HubContext } from '../context'
import { findSkills } from './find-skills'
import type { Skill } from './skill'

// Skills shipped with the CLI. The hub keeps a copy under .hub, which is not in git:
// the config lists the names, and sync puts the copy of the installed version back.
export const BUILTIN_SKILLS_DIR = join('.hub', 'builtin')
export const AGENTS_HUB_SKILL = 'agents-hub'

// Agents link to the copy in the hub, so its path stays the same across CLI updates.
export async function findBuiltinSkills(
  names: string[],
  context: HubContext,
  logger: Logger,
): Promise<Skill[]> {
  if (names.length === 0) {
    return []
  }

  const bundled = await findSkills(
    { dir: await getBundledSkillsDir(), origin: { kind: 'builtin' } },
    logger,
  )

  const skills: Skill[] = []
  for (const name of names) {
    const skill = bundled.find((candidate) => candidate.name === name)
    if (skill === undefined) {
      logger.warn(`built-in skill "${name}" does not exist in this version of agents-hub`)
      continue
    }

    skills.push({ ...skill, dir: join(context.hubDir, BUILTIN_SKILLS_DIR, name) })
  }

  return skills
}

// Writes the hub copies; changed only when this CLI version ships different files.
export async function restoreBuiltinSkills(names: string[], context: HubContext): Promise<void> {
  const bundledDir = await getBundledSkillsDir()

  for (const name of names) {
    const source = join(bundledDir, name)
    const hasSource = (await inspectPath(source)).kind === 'directory'
    if (!hasSource) {
      continue
    }

    const copy = join(context.hubDir, BUILTIN_SKILLS_DIR, name)
    const isCurrent =
      (await inspectPath(copy)).kind === 'directory' &&
      (await hashDirectory(copy)) === (await hashDirectory(source))
    if (isCurrent) {
      continue
    }

    await rm(copy, { recursive: true, force: true })
    await mkdir(join(context.hubDir, BUILTIN_SKILLS_DIR), { recursive: true })
    await cp(source, copy, { recursive: true })
  }
}

async function getBundledSkillsDir(): Promise<string> {
  return join(await findPackageDir(import.meta.url), 'skills')
}
