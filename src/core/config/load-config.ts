import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { parse, YAMLParseError } from 'yaml'
import { z } from 'zod'
import { listAdapters } from '../../adapters/registry'
import type { McpServer } from '../../adapters/shared/mcp-support'
import type { Logger } from '../../platform/log/logger'
import { resolvePath } from '../../platform/paths'
import type { HubContext } from '../context'
import {
  configInvalid,
  configInvalidYaml,
  configNotFound,
  duplicateTarget,
  unknownWorkspace,
} from './config-errors'
import {
  type LocalTarget,
  localConfigSchema,
  type SharedConfig,
  sharedConfigSchema,
  type Workspace,
} from './config-schema'
import type { PluginsConfig } from './plugins-schema'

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
  sources: SharedConfig['sources']
  workspaces: Record<string, Workspace>
  targets: Target[]
  sync: SharedConfig['sync']
  mcp: Record<string, McpServer>
  // Only "plugins sync" uses it. Undefined when the config has no list.
  plugins?: PluginsConfig
}

export async function loadHubConfig(context: HubContext): Promise<HubConfig> {
  const log = context.logger.child('config')
  const sharedPath = join(context.hubDir, SHARED_CONFIG_FILE)
  const localPath = join(context.hubDir, LOCAL_CONFIG_FILE)

  const sharedText = await readConfigFile(sharedPath)
  if (sharedText === undefined) {
    throw configNotFound(sharedPath)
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

  const mergedTargets = mergeTargets(
    toTargets(shared.targets, 'shared'),
    toTargets(local.targets, 'local'),
    log,
  )
  const targets = avoidClaimedHomes(mergedTargets, context, log)
  checkTargetWorkspaces(targets, shared.workspaces)
  log.debug(`targets: ${describeTargets(targets)}`)

  return {
    sources: shared.sources,
    workspaces: shared.workspaces,
    targets,
    sync: shared.sync,
    mcp: local.mcp,
    plugins: shared.plugins,
  }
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
      throw configInvalidYaml(path, error.message)
    }

    throw error
  }
}

export function validateConfig<Schema extends z.ZodType>(
  schema: Schema,
  data: unknown,
  path: string,
): z.output<Schema> {
  const result = schema.safeParse(data)
  if (!result.success) {
    throw configInvalid(path, result.error, z.prettifyError(result.error))
  }

  return result.data
}

// A target is identified by its id, or by its agent name when no id is given.
function toTargets(entries: LocalTarget[], layer: ConfigLayer): Target[] {
  const file = layer === 'shared' ? SHARED_CONFIG_FILE : LOCAL_CONFIG_FILE
  const seenIds = new Set<string>()

  return entries.map((entry) => {
    const id = entry.id ?? entry.agent
    if (seenIds.has(id)) {
      throw duplicateTarget(id, file)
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

// A variable such as CODEX_HOME is set for one profile. When that profile has a target of its own,
// a target without a home must not follow the variable there: both would manage one folder.
function avoidClaimedHomes(targets: Target[], context: HubContext, log: Logger): Target[] {
  const { environment, os } = context
  const resolveHome = (home: string) => resolvePath(home, environment.homeDir, environment)

  return targets.map((target) => {
    const adapter = listAdapters().find((candidate) => candidate.id === target.agent)
    if (target.home !== undefined || adapter?.homeEnv === undefined) {
      return target
    }

    const envHome = environment.env[adapter.homeEnv]
    if (envHome === undefined) {
      return target
    }

    const owner = targets.find(
      (other) =>
        other.agent === target.agent &&
        other.home !== undefined &&
        os.isSamePath(resolveHome(other.home), resolveHome(envHome)),
    )
    if (owner === undefined) {
      return target
    }

    log.debug(
      `target "${target.id}" ignores ${adapter.homeEnv}: it names the home of "${owner.id}"`,
    )

    return { ...target, home: adapter.defaultHome }
  })
}

function checkTargetWorkspaces(targets: Target[], workspaces: Record<string, Workspace>): void {
  for (const target of targets) {
    const hasWorkspace = Object.hasOwn(workspaces, target.workspace)
    if (!hasWorkspace) {
      throw unknownWorkspace(target.id, target.workspace, SHARED_CONFIG_FILE)
    }
  }
}

function describeTargets(targets: Target[]): string {
  if (targets.length === 0) {
    return 'none'
  }

  return targets.map((target) => target.id).join(', ')
}
