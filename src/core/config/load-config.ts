import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { parse, YAMLParseError } from 'yaml'
import { z } from 'zod'
import type { Logger } from '../../platform/log/logger'
import { HubError } from '../errors'
import {
  type LocalTarget,
  localConfigSchema,
  type SharedConfig,
  sharedConfigSchema,
  type Workspace,
} from './config-schema'

export const SHARED_CONFIG_FILE = 'agents-hub.yaml'
export const LOCAL_CONFIG_FILE = 'agents-hub.local.yaml'

export type ConfigLayer = 'shared' | 'local'

export interface Target {
  id: string
  agent: string
  workspace: string
  home?: string
  options: Record<string, unknown>
  layer: ConfigLayer
}

export interface HubConfig {
  hubDir: string
  sources: SharedConfig['sources']
  workspaces: Record<string, Workspace>
  targets: Target[]
}

export async function loadHubConfig(hubDir: string, logger: Logger): Promise<HubConfig> {
  const log = logger.child('config')
  const sharedPath = join(hubDir, SHARED_CONFIG_FILE)
  const localPath = join(hubDir, LOCAL_CONFIG_FILE)

  const sharedText = await readConfigFile(sharedPath)
  if (sharedText === undefined) {
    throw new HubError('CONFIG_NOT_FOUND', `Config file not found: ${sharedPath}`, {
      path: sharedPath,
    })
  }

  const localText = await readConfigFile(localPath)
  const hasLocalConfig = localText !== undefined

  const shared = validateConfig(sharedConfigSchema, parseYaml(sharedText, sharedPath), sharedPath)
  const local = validateConfig(
    localConfigSchema,
    parseYaml(localText ?? '', localPath) ?? {},
    localPath,
  )
  log.debug(`read ${sharedPath}`)
  if (hasLocalConfig) {
    log.debug(`read ${localPath}`)
  }

  const targets = mergeTargets(
    toTargets(shared.targets, 'shared'),
    toTargets(local.targets, 'local'),
    log,
  )
  checkTargetWorkspaces(targets, shared.workspaces)
  log.debug(`targets: ${describeTargets(targets)}`)

  return { hubDir, sources: shared.sources, workspaces: shared.workspaces, targets }
}

async function readConfigFile(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, 'utf8')
  } catch (error) {
    const isMissing = (error as NodeJS.ErrnoException).code === 'ENOENT'
    if (isMissing) {
      return undefined
    }

    throw error
  }
}

function parseYaml(text: string, path: string): unknown {
  try {
    return parse(text)
  } catch (error) {
    if (error instanceof YAMLParseError) {
      throw new HubError('CONFIG_INVALID_YAML', `Cannot read ${path}: ${error.message}`, { path })
    }

    throw error
  }
}

function validateConfig<Schema extends z.ZodType>(
  schema: Schema,
  data: unknown,
  path: string,
): z.output<Schema> {
  const result = schema.safeParse(data)
  if (result.success) {
    return result.data
  }

  const issues = result.error.issues.map((issue) => ({
    path: issue.path.join('.'),
    message: issue.message,
  }))
  throw new HubError(
    'CONFIG_INVALID',
    `Invalid config ${path}:\n${z.prettifyError(result.error)}`,
    {
      path,
      issues,
    },
  )
}

// A target is identified by its id, or by its agent name when no id is given.
function toTargets(entries: LocalTarget[], layer: ConfigLayer): Target[] {
  const seenIds = new Set<string>()

  return entries.map((entry) => {
    const id = entry.id ?? entry.agent
    if (seenIds.has(id)) {
      const file = layer === 'shared' ? SHARED_CONFIG_FILE : LOCAL_CONFIG_FILE
      throw new HubError(
        'CONFIG_DUPLICATE_TARGET',
        `Target "${id}" is declared twice in ${file}. Give each target a unique "id".`,
        { id, layer },
      )
    }

    seenIds.add(id)

    return {
      id,
      agent: entry.agent,
      workspace: entry.workspace,
      home: entry.home,
      options: entry.options ?? {},
      layer,
    }
  })
}

// A local target replaces the shared target with the same id.
function mergeTargets(sharedTargets: Target[], localTargets: Target[], log: Logger): Target[] {
  const localIds = new Set(localTargets.map((target) => target.id))
  const keptSharedTargets = sharedTargets.filter((target) => {
    const isOverridden = localIds.has(target.id)
    if (isOverridden) {
      log.info(`target "${target.id}" from ${LOCAL_CONFIG_FILE} replaces the shared one`)
    }

    return !isOverridden
  })

  return [...keptSharedTargets, ...localTargets]
}

function checkTargetWorkspaces(targets: Target[], workspaces: Record<string, Workspace>): void {
  for (const target of targets) {
    const hasWorkspace = Object.hasOwn(workspaces, target.workspace)
    if (!hasWorkspace) {
      throw new HubError(
        'CONFIG_UNKNOWN_WORKSPACE',
        `Target "${target.id}" uses workspace "${target.workspace}", which is not declared in ${SHARED_CONFIG_FILE}`,
        { targetId: target.id, workspace: target.workspace },
      )
    }
  }
}

function describeTargets(targets: Target[]): string {
  if (targets.length === 0) {
    return 'none'
  }

  return targets.map((target) => target.id).join(', ')
}
