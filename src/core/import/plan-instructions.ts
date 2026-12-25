import { readdir, readFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { GENERATED_MARKER } from '../../adapters/shared/agent-files'
import { hashText } from '../../platform/hash'
import { ignoreMissing } from '../../platform/ignore-missing'
import { inspectPath } from '../../platform/links/inspect'
import { isInsideDir, resolvePath } from '../../platform/paths'
import type { HubConfig } from '../config/load-config'
import type { HubContext } from '../context'
import type { ImportPlan, InstructionsItem, ItemBase } from './import-plan'
import {
  createKnownSections,
  type KnownSections,
  pickNewSections,
  rememberSections,
} from './instruction-sections'

const INSTRUCTIONS_DIR = 'instructions'

// Texts already met are remembered, so two agents with the same instructions share one copy.
interface InstructionScan {
  context: HubContext
  plan: ImportPlan
  seenInstructions: Map<string, string>
  knownSections: Map<string, KnownSections>
}

export async function createInstructionScan(
  context: HubContext,
  config: HubConfig,
  plan: ImportPlan,
): Promise<InstructionScan> {
  return {
    context,
    plan,
    seenInstructions: await readHubInstructions(context.hubDir),
    knownSections: await readKnownSections(config, context),
  }
}

export async function planInstructions(
  base: Omit<ItemBase, 'isNew'>,
  scan: InstructionScan,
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
