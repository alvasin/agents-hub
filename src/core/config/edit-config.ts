import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { type Document, isCollection, parseDocument } from 'yaml'
import type { z } from 'zod'
import { inspectPath } from '../../platform/links/inspect'
import { writeFileAtomic } from '../../platform/write-file-atomic'
import type { HubContext } from '../context'
import { configInvalidYaml } from './config-errors'
import {
  type LocalTarget,
  localConfigSchema,
  type RemoteSource,
  type SharedConfig,
  type SkillSelector,
  sharedConfigSchema,
} from './config-schema'
import { LOCAL_CONFIG_FILE, SHARED_CONFIG_FILE, validateConfig } from './load-config'

export interface WorkspaceAdditions {
  workspace: string
  instructions: string[]
  skills: string[]
}

// Returns false when there is nothing to change, so the file is left untouched.
type ConfigEdit = (document: Document, config: SharedConfig) => boolean

// Edits the YAML document instead of re-serializing data, so the user's comments,
// blank lines and key order survive.
function editSharedConfig(context: HubContext, edit: ConfigEdit): Promise<boolean> {
  return editConfig(join(context.hubDir, SHARED_CONFIG_FILE), sharedConfigSchema, edit)
}

async function editConfig<Schema extends z.ZodType>(
  path: string,
  schema: Schema,
  edit: (document: Document, config: z.output<Schema>) => boolean,
): Promise<boolean> {
  const document = parseDocument(await readFile(path, 'utf8'))
  if (document.errors.length > 0) {
    throw configInvalidYaml(path, document.errors[0]?.message ?? 'unknown error')
  }

  // An empty file parses to null; the loader reads it as an empty config too.
  const config = validateConfig(schema, document.toJS() ?? {}, path)
  if (!edit(document, config)) {
    return false
  }

  // A broken config must never reach the disk.
  validateConfig(schema, document.toJS(), path)
  await writeFileAtomic(path, document.toString())

  return true
}

export function addToWorkspace(
  context: HubContext,
  additions: WorkspaceAdditions,
): Promise<boolean> {
  return editSharedConfig(context, (document, config) => {
    const workspace = config.workspaces[additions.workspace]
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

    return hasChanges
  })
}

export async function addRemoteSource(context: HubContext, source: RemoteSource): Promise<void> {
  await editSharedConfig(context, (document) => {
    const node = document.createNode(source)
    // One line per source reads best: "- { github: owner/repo, skills: [seo] }".
    if (isCollection(node)) {
      node.flow = true
    }
    appendToList(document, ['sources', 'remote'], node)

    return true
  })
}

export async function removeRemoteSource(context: HubContext, index: number): Promise<void> {
  await editSharedConfig(context, (document) => document.deleteIn(['sources', 'remote', index]))
}

export async function addTarget(
  context: HubContext,
  target: { agent: string; workspace: string },
): Promise<void> {
  await editSharedConfig(context, (document) => {
    const node = document.createNode(target)
    if (isCollection(node)) {
      node.flow = true
    }
    appendToList(document, ['targets'], node)

    return true
  })
}

export async function removeTargets(context: HubContext, targetIds: string[]): Promise<void> {
  const ids = new Set(targetIds)
  const remove = (document: Document, config: { targets: LocalTarget[] }): boolean => {
    let hasChanges = false
    for (let index = config.targets.length - 1; index >= 0; index -= 1) {
      const target = config.targets[index]
      if (target !== undefined && ids.has(target.id ?? target.agent)) {
        document.deleteIn(['targets', index])
        hasChanges = true
      }
    }
    return hasChanges
  }

  await editSharedConfig(context, remove)

  const localPath = join(context.hubDir, LOCAL_CONFIG_FILE)
  const hasLocalConfig = (await inspectPath(localPath)).kind !== 'missing'
  if (hasLocalConfig) {
    await editConfig(localPath, localConfigSchema, remove)
  }
}

// addIn needs the list to exist; a key left to its schema default has none yet.
function appendToList(document: Document, path: string[], value: unknown): void {
  if (!document.hasIn(path)) {
    document.setIn(path, document.createNode([]))
  }

  document.addIn(path, value)
}

export async function setBuiltinSkills(context: HubContext, names: string[]): Promise<void> {
  await editSharedConfig(context, (document, config) => {
    const isSame = names.join('\n') === config.sources.builtin.join('\n')
    if (isSame) {
      return false
    }

    // The last one removed takes the key with it, so the config does not keep "builtin: []".
    if (names.length === 0) {
      return document.deleteIn(['sources', 'builtin'])
    }

    const node = document.createNode(names)
    if (isCollection(node)) {
      node.flow = true
    }

    document.setIn(['sources', 'builtin'], node)
    return true
  })
}

export async function setWorkspaceSkills(
  context: HubContext,
  workspace: string,
  selector: SkillSelector,
): Promise<void> {
  await editSharedConfig(context, (document) => {
    document.setIn(['workspaces', workspace, 'skills'], document.createNode(selector))
    return true
  })
}

export async function setSourceSkills(
  context: HubContext,
  sourceIndex: number,
  skills: string[],
): Promise<void> {
  await editSharedConfig(context, (document) => {
    const node = document.createNode(skills)
    if (isCollection(node)) {
      node.flow = true
    }

    document.setIn(['sources', 'remote', sourceIndex, 'skills'], node)
    return true
  })
}

// A name left in an explicit list would stop the next sync: the skill is not there any more.
export async function forgetSkill(context: HubContext, name: string): Promise<void> {
  await editSharedConfig(context, (document, config) => {
    let hasChanges = false

    for (const [workspaceName, { skills }] of Object.entries(config.workspaces)) {
      const remaining = dropFromSelector(skills, name)
      if (remaining !== skills) {
        document.setIn(['workspaces', workspaceName, 'skills'], document.createNode(remaining))
        hasChanges = true
      }
    }

    return hasChanges
  })
}

// Returns the same selector when it does not mention the skill.
function dropFromSelector(selector: SkillSelector, name: string): SkillSelector {
  if (selector === '*') {
    return selector
  }

  const names = Array.isArray(selector) ? selector : selector.exclude
  if (!names.includes(name)) {
    return selector
  }

  const remaining = names.filter((item) => item !== name)
  if (Array.isArray(selector)) {
    return remaining
  }

  return remaining.length === 0 ? '*' : { exclude: remaining }
}
