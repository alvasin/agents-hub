import { readdir, readFile, stat } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { GENERATED_MARKER } from '../../adapters/agent-files'
import { getAdapter } from '../../adapters/registry'
import { hashDirectory, hashText } from '../../platform/hash'
import { ignoreMissing } from '../../platform/ignore-missing'
import { inspectPath } from '../../platform/links/inspect'
import { isInsideDir, resolvePath } from '../../platform/paths'
import type { HubConfig, Target } from '../config/load-config'
import type { HubContext } from '../context'
import type { Manifest } from '../sync/manifest'
import { hasHome, resolveTargetHome } from '../sync/target-home'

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
  text: string
  // Relative to the hub, with forward slashes, as written in the config.
  destination: string
}

export interface SkillItem extends ItemBase {
  kind: 'skill'
  name: string
  // A link is followed, so the hub gets the real files.
  source: string
  destination: string
}

export type ImportItem = InstructionsItem | SkillItem

export type ImportSkipReason = 'name-conflict' | 'file-exists' | 'broken-link'

export interface ImportSkip {
  targetId: string
  path: string
  reason: ImportSkipReason
}

export interface ImportPlan {
  items: ImportItem[]
  skipped: ImportSkip[]
}

// Shared state of one import run. Content already met is remembered, so two agents with
// the same skill or text share one copy.
interface ImportScan {
  context: HubContext
  hubSkillsDir: string
  seenInstructions: Map<string, string>
  seenSkills: Map<string, string>
  // Where the first agent's instructions went. In reference mode that agent is the reference,
  // and the other agents' instructions are replaced by these.
  firstInstructions?: string
  plan: ImportPlan
}

// Merge: every agent adds what the hub does not have yet.
// Reference: only that agent adds content; the others give up what the hub already holds.
export type ImportMode = { kind: 'merge' } | { kind: 'reference'; targetId: string }

type SkillSource =
  { kind: 'skill'; dir: string } | { kind: 'broken-link' } | { kind: 'not-a-skill' }

export async function planImport(
  context: HubContext,
  config: HubConfig,
  targets: Target[],
  manifest: Manifest,
  mode: ImportMode = { kind: 'merge' },
): Promise<ImportPlan> {
  const scan: ImportScan = {
    context,
    hubSkillsDir: resolvePath(
      config.sources.local[0] ?? 'skills',
      context.hubDir,
      context.environment,
    ),
    seenInstructions: await readHubInstructions(context.hubDir),
    seenSkills: new Map(),
    plan: { items: [], skipped: [] },
  }

  for (const target of orderReferenceFirst(targets, mode)) {
    const canAddContent = mode.kind === 'merge' || mode.targetId === target.id
    const adapter = getAdapter(target.agent)
    const home = resolveTargetHome(target.home, adapter, context)
    if (!(await hasHome(home))) {
      continue
    }

    const recorded = recordedPaths(manifest, target.id, home, context)
    const base = { targetId: target.id, home, workspace: target.workspace }
    const { instructionsFile, skillsDir: agentSkillsDir, agentSkillsDirs } = adapter.importLayout

    if (instructionsFile !== undefined) {
      const path = join(home, instructionsFile)
      if (!recorded(path)) {
        await planInstructions({ ...base, original: path }, canAddContent, scan)
      }
    }

    const agentOwnDirs = (agentSkillsDirs ?? []).map((dir) => join(home, dir))
    const isAgentOwn = (path: string) =>
      agentOwnDirs.some((dir) => context.os.isSamePath(dir, path))
    const isSkipped = (path: string) => recorded(path) || isAgentOwn(path)
    await planSkills(base, join(home, agentSkillsDir), isSkipped, canAddContent, scan)
  }

  return scan.plan
}

function orderReferenceFirst(targets: Target[], mode: ImportMode): Target[] {
  if (mode.kind === 'merge') {
    return targets
  }

  const reference = targets.filter((target) => target.id === mode.targetId)
  const others = targets.filter((target) => target.id !== mode.targetId)

  return [...reference, ...others]
}

async function planInstructions(
  base: Omit<ItemBase, 'isNew'>,
  canAddContent: boolean,
  scan: ImportScan,
): Promise<void> {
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

  if (!canAddContent) {
    planReplacedInstructions(base, text, scan)
    return
  }

  const existing = scan.seenInstructions.get(hashText(text))
  if (existing !== undefined) {
    scan.firstInstructions ??= existing
    plan.items.push({ ...base, kind: 'instructions', text, destination: existing, isNew: false })
    return
  }

  const destination = `${INSTRUCTIONS_DIR}/${base.targetId}.md`
  const isTaken = (await inspectPath(join(context.hubDir, destination))).kind !== 'missing'
  if (isTaken) {
    plan.skipped.push({ targetId: base.targetId, path: base.original, reason: 'file-exists' })
    return
  }

  scan.seenInstructions.set(hashText(text), destination)
  scan.firstInstructions ??= destination
  plan.items.push({ ...base, kind: 'instructions', text, destination, isNew: true })
}

// The agent will read the reference instructions instead; its own file goes to the backup.
function planReplacedInstructions(
  base: Omit<ItemBase, 'isNew'>,
  text: string,
  scan: ImportScan,
): void {
  const destination = scan.firstInstructions
  if (destination === undefined) {
    return
  }

  scan.plan.items.push({ ...base, kind: 'instructions', text, destination, isNew: false })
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

async function planSkills(
  base: Omit<ItemBase, 'isNew' | 'original'>,
  agentSkillsDir: string,
  isSkipped: (path: string) => boolean,
  canAddContent: boolean,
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
    if (found.kind === 'broken-link') {
      plan.skipped.push({ targetId: base.targetId, path: original, reason: 'broken-link' })
      continue
    }
    if (found.kind === 'not-a-skill') {
      continue
    }

    const source = found.dir
    const destination = join(scan.hubSkillsDir, name)
    const hash = await hashDirectory(source)
    const seenHash = scan.seenSkills.get(name) ?? (await hashExisting(destination))
    const isUnknownToHub = seenHash === undefined
    // Outside the reference, a skill the hub lacks stays the agent's own.
    const isLeftToAgent = !canAddContent && isUnknownToHub
    if (isLeftToAgent) {
      continue
    }

    const isNameConflict = canAddContent && !isUnknownToHub && seenHash !== hash
    if (isNameConflict) {
      plan.skipped.push({ targetId: base.targetId, path: original, reason: 'name-conflict' })
      continue
    }

    scan.seenSkills.set(name, seenHash ?? hash)
    const isNew = isUnknownToHub
    plan.items.push({ ...base, kind: 'skill', name, original, source, destination, isNew })
  }
}

// A stray file, a folder without SKILL.md or a link into the hub is not a skill to import.
async function findSkillSource(path: string, context: HubContext): Promise<SkillSource> {
  const state = await inspectPath(path)

  let dir: string
  switch (state.kind) {
    case 'missing':
    case 'file':
      return { kind: 'not-a-skill' }
    case 'directory':
      dir = path
      break
    case 'link':
      if (state.isBroken) {
        return { kind: 'broken-link' }
      }
      if (isInsideDir(context.hubDir, state.target)) {
        return { kind: 'not-a-skill' }
      }
      dir = state.target
      break
  }

  const skillFile = await stat(join(dir, 'SKILL.md')).catch(ignoreMissing)
  if (skillFile === undefined) {
    return { kind: 'not-a-skill' }
  }

  return { kind: 'skill', dir }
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

// Tells whether the hub already manages a path of this target in its current home.
function recordedPaths(
  manifest: Manifest,
  targetId: string,
  home: string,
  context: HubContext,
): (path: string) => boolean {
  const { isSamePath } = context.os
  const target = manifest.targets[targetId]
  const isCurrentHome = target !== undefined && isSamePath(target.home, home)
  if (!isCurrentHome) {
    return () => false
  }

  return (path) => target.entries.some((entry) => isSamePath(entry.path, path))
}
