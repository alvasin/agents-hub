import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { type Document, parseDocument } from 'yaml'
import { writeFileAtomic } from '../../platform/write-file-atomic'
import type { HubContext } from '../context'
import { configInvalidYaml } from './config-errors'
import { sharedConfigSchema } from './config-schema'
import { SHARED_CONFIG_FILE, validateConfig } from './load-config'

export interface WorkspaceAdditions {
  workspace: string
  instructions: string[]
  skills: string[]
}

// Edits the YAML document instead of re-serializing data, so the user's comments,
// blank lines and key order survive. Returns false when there was nothing to add.
export async function addToWorkspace(
  context: HubContext,
  additions: WorkspaceAdditions,
): Promise<boolean> {
  const path = join(context.hubDir, SHARED_CONFIG_FILE)
  const document = parseDocument(await readFile(path, 'utf8'))
  if (document.errors.length > 0) {
    throw configInvalidYaml(path, document.errors[0]?.message ?? 'unknown error')
  }

  const before = validateConfig(sharedConfigSchema, document.toJS(), path)
  const workspace = before.workspaces[additions.workspace]
  if (workspace === undefined) {
    throw new Error(`workspace "${additions.workspace}" is missing from a validated config`)
  }

  const workspacePath = ['workspaces', additions.workspace]
  let hasChanges = false

  for (const instruction of new Set(additions.instructions)) {
    if (!workspace.instructions.includes(instruction)) {
      appendToList(document, [...workspacePath, 'instructions'], instruction)
      hasChanges = true
    }
  }

  // "*" and exclude lists already pick up new skills; only an explicit list needs the name.
  const { skills } = workspace
  if (Array.isArray(skills)) {
    for (const skill of new Set(additions.skills)) {
      if (!skills.includes(skill)) {
        appendToList(document, [...workspacePath, 'skills'], skill)
        hasChanges = true
      }
    }
  }

  if (!hasChanges) {
    return false
  }

  // A broken config must never reach the disk.
  validateConfig(sharedConfigSchema, document.toJS(), path)
  await writeFileAtomic(path, document.toString())

  return true
}

// addIn needs the list to exist; a key left to its schema default has none yet.
function appendToList(document: Document, path: string[], value: string): void {
  if (!document.hasIn(path)) {
    document.setIn(path, document.createNode([]))
  }

  document.addIn(path, value)
}
