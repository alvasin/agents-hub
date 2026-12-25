import { readdir, readFile, stat } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { getAdapter } from '../../adapters/registry'
import { GENERATED_MARKER } from '../../adapters/shared/agent-files'
import { hashDirectory, hashText } from '../../platform/hash'
import { ignoreMissing } from '../../platform/ignore-missing'
import { inspectPath } from '../../platform/links/inspect'
import { isInsideDir, resolvePath } from '../../platform/paths'
import type { HubConfig, Target } from '../config/load-config'
import type { HubContext } from '../context'
import { findKeptOutReason, type KeptOutReason } from '../skills/kept-out'
import type { Skill } from '../skills/skill'
import type { Manifest } from '../state/manifest'
import { isRecorded } from '../state/manifest-updates'
import { hasHome, isStoredInHub, resolveTargetHome } from '../state/target-home'
import {
  createKnownSections,
  type KnownSections,
  pickNewSections,
  rememberSections,
  type SectionConflict,
} from './instruction-sections'

export const INSTRUCTIONS_DIR = 'instructions'

interface ItemBase {
  targetId: string
  home: string
  workspace: string
  // The file or folder in the agent home that the next sync replaces.
  original: string
  // False when the hub already has the same content: nothing is copied.
  isNew: boolean
}

export interface InstructionsItem extends ItemBase {
  kind: 'instructions'
  // Without the sections the hub already has.
  text: string
  repeatedSections: number
  // Sections whose heading is in the hub with a different text; both texts stay.
  sectionConflicts: SectionConflict[]
  // Relative to the hub, with forward slashes, as written in the config.
  destination: string
}

export interface SkillItem extends ItemBase {
  kind: 'skill'
  name: string
  destination: string
  // The user chose this version over the hub's: the hub's goes to backups first.
  replacesHubVersion: boolean
}

export type ImportItem = InstructionsItem | SkillItem

export type ImportSkipReason =
  'name-conflict' | 'agents-differ' | 'file-exists' | 'broken-link' | KeptOutReason

export interface ImportSkip {
  targetId: string
  path: string
  reason: ImportSkipReason
}

// Whose version of a skill every agent gets when the versions differ.
export type KeptVersion = { kind: 'hub' } | { kind: 'agent'; targetId: string }

export interface SkillVersion {
  kept: KeptVersion
  path: string
  // Agents with exactly this content; empty when only the hub has it.
  targetIds: string[]
}

export interface VersionConflict {
  name: string
  versions: SkillVersion[]
}

export interface ImportPlan {
  items: ImportItem[]
  skipped: ImportSkip[]
  // Skills with different content under one name and no version chosen yet.
  conflicts: VersionConflict[]
}

interface FoundSkill extends Omit<ItemBase, 'isNew'> {
  name: string
  hash: string
}

// Shared state of one import run. Texts already met are remembered, so two agents with
// the same instructions share one copy.
interface ImportScan {
  context: HubContext
  hubSkillsDir: string
  seenInstructions: Map<string, string>
  knownSections: Map<string, KnownSections>
  // Every skill of the hub, also those of connected repositories: name -> folder.
  hubSkillDirs: Map<string, string>
  foundSkills: FoundSkill[]
  plan: ImportPlan
}

type SkillSource =
  { kind: 'skill' } | { kind: 'not-a-skill' } | { kind: 'skipped'; reason: ImportSkipReason }

export async function planImport(
  context: HubContext,
  config: HubConfig,
  hubSkills: Skill[],
  targets: Target[],
  manifest: Manifest,
  // Skill name -> the version the user chose.
  keptVersions: ReadonlyMap<string, KeptVersion>,
): Promise<ImportPlan> {
  const scan: ImportScan = {
    context,
    hubSkillsDir: resolvePath(
      config.sources.local[0] ?? 'skills',
      context.hubDir,
      context.environment,
    ),
    seenInstructions: await readHubInstructions(context.hubDir),
    knownSections: await readKnownSections(config, context),
    hubSkillDirs: new Map(hubSkills.map((skill) => [skill.name, skill.dir])),
    foundSkills: [],
    plan: { items: [], skipped: [], conflicts: [] },
  }

  for (const target of targets) {
    const adapter = getAdapter(target.agent)
    const home = resolveTargetHome(target.home, adapter, context)
    if (!(await hasHome(home))) {
      continue
    }

    const { isSamePath } = context.os
    const recorded = (path: string) => isRecorded(manifest, target.id, home, path, isSamePath)
    const base = { targetId: target.id, home, workspace: target.workspace }
    const { instructionsFile, skillsDir: agentSkillsDir, agentSkillsDirs } = adapter.importLayout

    if (instructionsFile !== undefined) {
      const path = join(home, instructionsFile)
      if (!recorded(path)) {
        await planInstructions({ ...base, original: path }, scan)
      }
    }

    const agentOwnDirs = (agentSkillsDirs ?? []).map((dir) => join(home, dir))
    const isAgentOwn = (path: string) => agentOwnDirs.some((dir) => isSamePath(dir, path))
    const isSkipped = (path: string) => recorded(path) || isAgentOwn(path)
    await findSkills(base, join(home, agentSkillsDir), isSkipped, scan)
  }

  await planSkills(scan, keptVersions)

  return scan.plan
}

export function pickInstructions(plan: ImportPlan): ImportPlan {
  return {
    items: plan.items.filter((item) => item.kind === 'instructions'),
    skipped: plan.skipped.filter((skip) => skip.reason === 'file-exists'),
    conflicts: [],
  }
}

async function planInstructions(base: Omit<ItemBase, 'isNew'>, scan: ImportScan): Promise<void> {
  const { context, plan } = scan
  const state = await inspectPath(base.original)
  if (state.kind !== 'file') {
    return
  }

  const original = await readFile(base.original, 'utf8')
  if (original.startsWith(GENERATED_MARKER)) {
    return
  }

  const text = await expandImports(original, base.original, context)
  if (text === '') {
    return
  }

  // Agents of one workspace read the same files, so only there a section can be left out.
  const known = scan.knownSections.get(base.workspace) ?? createKnownSections()
  scan.knownSections.set(base.workspace, known)
  const existing = scan.seenInstructions.get(hashText(text))
  if (existing !== undefined) {
    rememberSections(known, text, existing)
    plan.items.push(createKnownInstructions(base, text, existing))
    return
  }

  const added = pickNewSections(text, known)
  if (added.text === '' && added.repeatedFile !== undefined) {
    plan.items.push(createKnownInstructions(base, text, added.repeatedFile))
    return
  }

  const destination = `${INSTRUCTIONS_DIR}/${base.targetId}.md`
  const isTaken = (await inspectPath(join(context.hubDir, destination))).kind !== 'missing'
  if (isTaken) {
    plan.skipped.push({ targetId: base.targetId, path: base.original, reason: 'file-exists' })
    return
  }

  scan.seenInstructions.set(hashText(added.text), destination)
  rememberSections(known, added.text, destination)
  plan.items.push({
    ...base,
    kind: 'instructions',
    text: added.text,
    repeatedSections: added.repeatedCount,
    sectionConflicts: added.conflicts,
    destination,
    isNew: true,
  })
}

function createKnownInstructions(
  base: Omit<ItemBase, 'isNew'>,
  text: string,
  destination: string,
): InstructionsItem {
  return {
    ...base,
    kind: 'instructions',
    text,
    repeatedSections: 0,
    sectionConflicts: [],
    destination,
    isNew: false,
  }
}

// Claude Code files often hold only `@path` lines. Lines pointing into the hub are already
// imported; others are replaced by the file's text so the hub does not depend on them.
async function expandImports(text: string, file: string, context: HubContext): Promise<string> {
  const lines: string[] = []

  for (const line of text.split(/\r?\n/)) {
    const reference = /^@(\S+)\s*$/.exec(line)?.[1]
    if (reference === undefined) {
      lines.push(line)
      continue
    }

    const path = resolvePath(reference, dirname(file), context.environment)
    if (isInsideDir(context.hubDir, path)) {
      continue
    }

    const content = await readFile(path, 'utf8').catch(ignoreMissing)
    lines.push(content?.trimEnd() ?? line)
  }

  return lines.join('\n').trim()
}

async function findSkills(
  base: Omit<ItemBase, 'isNew' | 'original'>,
  agentSkillsDir: string,
  isSkipped: (path: string) => boolean,
  scan: ImportScan,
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

async function planSkills(
  scan: ImportScan,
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
  scan: ImportScan,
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

async function readHubInstructions(hubDir: string): Promise<Map<string, string>> {
  const byHash = new Map<string, string>()
  const names = await readdir(join(hubDir, INSTRUCTIONS_DIR)).catch(ignoreMissing)

  const markdownNames = (names ?? []).filter((name) => name.endsWith('.md'))
  for (const name of markdownNames) {
    const text = await readFile(join(hubDir, INSTRUCTIONS_DIR, name), 'utf8').catch(ignoreMissing)
    if (text !== undefined) {
      byHash.set(hashText(text.trim()), `${INSTRUCTIONS_DIR}/${basename(name)}`)
    }
  }

  return byHash
}

async function readKnownSections(
  config: HubConfig,
  context: HubContext,
): Promise<Map<string, KnownSections>> {
  const byWorkspace = new Map<string, KnownSections>()

  for (const [name, workspace] of Object.entries(config.workspaces)) {
    const known = createKnownSections()
    byWorkspace.set(name, known)
    for (const file of workspace.instructions) {
      const path = resolvePath(file, context.hubDir, context.environment)
      const text = await readFile(path, 'utf8').catch(ignoreMissing)
      if (text !== undefined) {
        rememberSections(known, text, file)
      }
    }
  }

  return byWorkspace
}
