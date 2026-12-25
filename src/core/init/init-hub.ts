import { mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { listAdapters } from '../../adapters/registry'
import { ignoreMissing } from '../../platform/ignore-missing'
import { inspectPath } from '../../platform/links/inspect'
import { writeFileAtomic } from '../../platform/write-file-atomic'
import { isAutosyncOn } from '../autosync/autosync-state'
import { LOCAL_CONFIG_FILE, loadHubConfig, SHARED_CONFIG_FILE } from '../config/load-config'
import type { HubContext } from '../context'
import { saveHubLocation } from '../hub-location'
import { hasHome, resolveTargetHome } from '../state/target-home'
import { type HookResult, hasGitRepository, installSyncHooks, removeSyncHooks } from './git-hooks'

const INSTRUCTIONS_FILE = join('instructions', 'AGENTS.md')
const SKILLS_DIR = 'skills'
// Machine state and machine-specific settings stay out of the hub repository.
export const IGNORED_ENTRIES = ['.hub/', LOCAL_CONFIG_FILE]

// Skills are compared byte by byte, and core.autocrlf would change line endings in a clone.
const GIT_ATTRIBUTES = '* -text\n'

export interface InstalledAgent {
  id: string
  home: string
  isOptIn: boolean
}

export interface InitOptions {
  agents?: string[]
}

export interface InitResult {
  created: string[]
  pathFile: string
  // Undefined when the hub folder is not a git repository.
  hooks?: HookResult[]
}

// Safe to run again: it only adds what is missing and never overwrites the user's files.
export async function initHub(context: HubContext, options?: InitOptions): Promise<InitResult> {
  const { hubDir } = context
  const created: string[] = []

  await createDirIfMissing(join(hubDir, SKILLS_DIR), created)
  await createConfigIfMissing(context, options, created)
  await createFileIfMissing(join(hubDir, '.gitattributes'), GIT_ATTRIBUTES, created)
  await addIgnoredEntries(hubDir, created)

  const pathFile = await saveHubLocation(hubDir, context)
  const config = await loadHubConfig(context)

  if (!(await hasGitRepository(hubDir))) {
    return { created, pathFile }
  }

  if (await isAutosyncOn(config, context)) {
    return { created, pathFile, hooks: await installSyncHooks(hubDir) }
  }

  return { created, pathFile, hooks: await removeSyncHooks(hubDir) }
}

export async function hasHubConfig(dir: string): Promise<boolean> {
  const state = await inspectPath(join(dir, SHARED_CONFIG_FILE))

  return state.kind === 'file'
}

// Default targets need an existing agent home or they would be skipped on every sync.
export async function findInstalledAgents(context: HubContext): Promise<InstalledAgent[]> {
  const installedAgents: InstalledAgent[] = []
  for (const adapter of listAdapters()) {
    const home = resolveTargetHome(undefined, adapter, context)
    if (await hasHome(home)) {
      installedAgents.push({ id: adapter.id, home, isOptIn: adapter.isOptIn === true })
    }
  }

  return installedAgents
}

// The template belongs to a new config only: in an existing hub the user may have renamed it.
async function createConfigIfMissing(
  context: HubContext,
  options: InitOptions | undefined,
  created: string[],
): Promise<void> {
  const configPath = join(context.hubDir, SHARED_CONFIG_FILE)
  const state = await inspectPath(configPath)
  if (state.kind !== 'missing') {
    return
  }

  // The config goes last, so an interrupted init starts over instead of missing a file.
  const instructionsPath = join(context.hubDir, INSTRUCTIONS_FILE)
  await createFileIfMissing(instructionsPath, '# Instructions for all agents\n', created)
  await createFileIfMissing(configPath, await renderInitialConfig(context, options), created)
}

async function renderInitialConfig(context: HubContext, options?: InitOptions): Promise<string> {
  let agents = options?.agents
  if (agents === undefined) {
    const installed = await findInstalledAgents(context)
    agents = installed.filter((agent) => !agent.isOptIn).map((agent) => agent.id)
  }

  let targets = 'targets: []'
  if (agents.length > 0) {
    const lines = agents.map((agent) => `  - { agent: ${agent}, workspace: personal }`)
    targets = ['targets:', ...lines].join('\n')
  }

  return [
    'version: 1',
    'workspaces:',
    '  personal:',
    `    instructions: [${INSTRUCTIONS_FILE.replaceAll('\\', '/')}]`,
    targets,
    'sync:',
    '  auto: true',
    '  collect: true',
    '',
  ].join('\n')
}

async function createDirIfMissing(path: string, created: string[]): Promise<void> {
  const state = await inspectPath(path)
  if (state.kind !== 'missing') {
    return
  }

  await mkdir(path, { recursive: true })
  created.push(path)
}

async function createFileIfMissing(
  path: string,
  content: string,
  created: string[],
): Promise<void> {
  const state = await inspectPath(path)
  if (state.kind !== 'missing') {
    return
  }

  await writeFileAtomic(path, content)
  created.push(path)
}

// Exported for push, which must not send these files even when the user edited .gitignore.
export async function addIgnoredEntries(hubDir: string, created: string[] = []): Promise<void> {
  const path = join(hubDir, '.gitignore')
  const current = await readFile(path, 'utf8').catch(ignoreMissing)
  const missing = findMissingEntries(current)
  if (missing.length === 0) {
    return
  }

  if (current === undefined) {
    created.push(path)
  }

  let text = current ?? ''
  const needsLineBreak = text !== '' && !text.endsWith('\n')
  if (needsLineBreak) {
    text = `${text}\n`
  }

  await writeFileAtomic(path, `${text}${missing.join('\n')}\n`)
}

export async function findMissingIgnoredEntries(hubDir: string): Promise<string[]> {
  return findMissingEntries(await readFile(join(hubDir, '.gitignore'), 'utf8').catch(ignoreMissing))
}

function findMissingEntries(gitignore: string | undefined): string[] {
  const lines = (gitignore ?? '').split(/\r?\n/)

  return IGNORED_ENTRIES.filter((entry) => !lines.includes(entry))
}
