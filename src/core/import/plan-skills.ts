import { readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { hashDirectory } from '../../platform/hash'
import { ignoreMissing } from '../../platform/ignore-missing'
import { inspectPath } from '../../platform/links/inspect'
import { isInsideDir, resolvePath } from '../../platform/paths'
import type { HubConfig } from '../config/load-config'
import type { HubContext } from '../context'
import { findKeptOutReason } from '../skills/kept-out'
import type { Skill } from '../skills/skill'
import { isStoredInHub } from '../state/target-home'
import type {
  ImportPlan,
  ImportSkipReason,
  ItemBase,
  KeptVersion,
  SkillVersion,
} from './import-plan'

interface FoundSkill extends Omit<ItemBase, 'isNew'> {
  name: string
  hash: string
}

interface SkillScan {
  context: HubContext
  plan: ImportPlan
  hubSkillsDir: string
  // Every skill of the hub, also those of connected repositories: name -> folder.
  hubSkillDirs: Map<string, string>
  foundSkills: FoundSkill[]
}

type SkillSource =
  { kind: 'skill' } | { kind: 'not-a-skill' } | { kind: 'skipped'; reason: ImportSkipReason }

export function createSkillScan(
  context: HubContext,
  config: HubConfig,
  hubSkills: Skill[],
  plan: ImportPlan,
): SkillScan {
  const hubSkillsDir = resolvePath(
    config.sources.local[0] ?? 'skills',
    context.hubDir,
    context.environment,
  )

  return {
    context,
    plan,
    hubSkillsDir,
    hubSkillDirs: new Map(hubSkills.map((skill) => [skill.name, skill.dir])),
    foundSkills: [],
  }
}

export async function findSkills(
  base: Omit<ItemBase, 'isNew' | 'original'>,
  agentSkillsDir: string,
  isSkipped: (path: string) => boolean,
  scan: SkillScan,
): Promise<void> {
  const { context, plan } = scan
  const entries = await readdir(agentSkillsDir).catch(ignoreMissing)

  for (const name of entries ?? []) {
    // Dot folders belong to the agent itself, like the folders its adapter lists.
    const original = join(agentSkillsDir, name)
    const isOwnedElsewhere = name.startsWith('.') || isSkipped(original)
    if (isOwnedElsewhere) {
      continue
    }

    const found = await findSkillSource(original, context)
    if (found.kind === 'skipped') {
      plan.skipped.push({ targetId: base.targetId, path: original, reason: found.reason })
      continue
    }
    if (found.kind === 'not-a-skill') {
      continue
    }

    const hash = await hashDirectory(original)
    scan.foundSkills.push({ ...base, name, original, hash })
  }
}

export async function planSkills(
  scan: SkillScan,
  keptVersions: ReadonlyMap<string, KeptVersion>,
): Promise<void> {
  const names = new Set(scan.foundSkills.map((skill) => skill.name))

  for (const name of names) {
    const copies = scan.foundSkills.filter((skill) => skill.name === name)
    await planSkill(name, copies, keptVersions.get(name), scan)
  }
}

// One version of a skill goes to the hub. Copies with other content give way to it only when
// the user chose the version; otherwise they stay with their agents as a conflict. When only the
// agents have the skill and their copies differ, none is taken: the hub does not pick for the user.
async function planSkill(
  name: string,
  copies: FoundSkill[],
  kept: KeptVersion | undefined,
  scan: SkillScan,
): Promise<void> {
  const { plan } = scan
  const ownDir = join(scan.hubSkillsDir, name)
  const hubDir = scan.hubSkillDirs.get(name) ?? ownDir
  // The user may keep the skill in a subfolder: a second copy beside it could lose to it.
  const destination = isInsideDir(scan.hubSkillsDir, hubDir) ? hubDir : ownDir
  const hubHash = await hashExisting(hubDir)
  const isInHub = hubHash !== undefined
  // A skill of a connected repository is not replaced: the user's own folder wins over it.
  const isDestinationTaken = (await inspectPath(destination)).kind !== 'missing'

  const chosenCopy =
    kept?.kind === 'agent' ? copies.find((copy) => copy.targetId === kept.targetId) : undefined
  const isChosen = chosenCopy !== undefined || (kept?.kind === 'hub' && isInHub)
  const versions = listVersions(copies, hubDir, hubHash)
  if (!isChosen && versions.length > 1) {
    plan.conflicts.push({ name, versions })
  }

  const isUndecided = !isChosen && !isInHub && versions.length > 1
  if (isUndecided) {
    for (const { targetId, original } of copies) {
      plan.skipped.push({ targetId, path: original, reason: 'agents-differ' })
    }
    return
  }

  const winner = chosenCopy ?? copies[0]
  const winnerHash = chosenCopy?.hash ?? hubHash ?? winner?.hash

  for (const copy of copies) {
    const { hash, ...found } = copy
    const givesWay = isChosen || hash === winnerHash
    if (!givesWay) {
      plan.skipped.push({
        targetId: copy.targetId,
        path: copy.original,
        reason: 'name-conflict',
      })
      continue
    }

    const isNew = copy === winner && winnerHash !== hubHash
    const replacesHubVersion = isNew && isDestinationTaken
    plan.items.push({ ...found, kind: 'skill', destination, isNew, replacesHubVersion })
  }
}

function listVersions(
  copies: FoundSkill[],
  hubDir: string,
  hubHash: string | undefined,
): SkillVersion[] {
  const byHash = new Map<string, SkillVersion>()
  if (hubHash !== undefined) {
    byHash.set(hubHash, { kept: { kind: 'hub' }, path: hubDir, targetIds: [] })
  }

  for (const { hash, targetId, original } of copies) {
    const known = byHash.get(hash)
    if (known !== undefined) {
      known.targetIds.push(targetId)
      continue
    }

    byHash.set(hash, { kept: { kind: 'agent', targetId }, path: original, targetIds: [targetId] })
  }

  return [...byHash.values()]
}

// A stray file, a folder without SKILL.md or anything stored in the hub is not a skill to import.
async function findSkillSource(path: string, context: HubContext): Promise<SkillSource> {
  const state = await inspectPath(path)
  if (state.kind === 'missing' || state.kind === 'file') {
    return { kind: 'not-a-skill' }
  }
  if (state.kind === 'link' && state.isBroken) {
    return { kind: 'skipped', reason: 'broken-link' }
  }
  if (await isStoredInHub(path, context)) {
    return { kind: 'not-a-skill' }
  }

  const skillFile = await stat(join(path, 'SKILL.md')).catch(ignoreMissing)
  if (skillFile === undefined) {
    return { kind: 'not-a-skill' }
  }

  const reason = await findKeptOutReason(path)
  return reason === undefined ? { kind: 'skill' } : { kind: 'skipped', reason }
}

async function hashExisting(dir: string): Promise<string | undefined> {
  const state = await inspectPath(dir)
  if (state.kind === 'missing') {
    return undefined
  }

  return hashDirectory(dir)
}
