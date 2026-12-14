import { mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { listAdapters } from '../../adapters/registry'
import { ignoreMissing } from '../../platform/ignore-missing'
import { inspectPath } from '../../platform/links/inspect'
import { writeFileAtomic } from '../../platform/write-file-atomic'
import { LOCAL_CONFIG_FILE, loadHubConfig, SHARED_CONFIG_FILE } from '../config/load-config'
import type { HubContext } from '../context'
import { saveHubLocation } from '../hub-location'
import { resolveTargetHome } from '../sync/target-home'
import { type HookResult, hasGitRepository, installSyncHooks, removeSyncHooks } from './git-hooks'

const INSTRUCTIONS_FILE = join('instructions', 'AGENTS.md')
const SKILLS_DIR = 'skills'
// Machine state and machine-specific settings stay out of the hub repository.
const IGNORED_ENTRIES = ['.hub/', LOCAL_CONFIG_FILE]

export interface InitResult {
  created: string[]
  pathFile: string
  // Undefined when the hub folder is not a git repository.
  hooks?: HookResult[]
}

// Safe to run again: it only adds what is missing and never overwrites the user's files.
export async function initHub(context: HubContext): Promise<InitResult> {
  const { hubDir } = context
  const created: string[] = []

  await createDirIfMissing(join(hubDir, SKILLS_DIR), created)
  await createFileIfMissing(
    join(hubDir, INSTRUCTIONS_FILE),
    '# Instructions for all agents\n',
    created,
  )
  await createFileIfMissing(
    join(hubDir, SHARED_CONFIG_FILE),
    await renderDefaultConfig(context),
    created,
  )
  await addIgnoredEntries(join(hubDir, '.gitignore'), created)

  const pathFile = await saveHubLocation(hubDir, context)
  const config = await loadHubConfig(context)

  if (!(await hasGitRepository(hubDir))) {
    return { created, pathFile }
  }

  if (config.sync.auto) {
    return { created, pathFile, hooks: await installSyncHooks(hubDir) }
  }

  return { created, pathFile, hooks: await removeSyncHooks(hubDir) }
}

// Only agents whose home already exists get a target; others would be skipped on every sync.
async function renderDefaultConfig(context: HubContext): Promise<string> {
  const installedAgents: string[] = []
  for (const adapter of listAdapters()) {
    const home = resolveTargetHome(undefined, adapter, context)
    const homeState = await inspectPath(home)
    if (homeState.kind === 'directory' || homeState.kind === 'link') {
      installedAgents.push(adapter.id)
    }
  }

  let targets = 'targets: []'
  if (installedAgents.length > 0) {
    const lines = installedAgents.map((agent) => `  - { agent: ${agent}, workspace: personal }`)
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

async function addIgnoredEntries(path: string, created: string[]): Promise<void> {
  const current = await readFile(path, 'utf8').catch(ignoreMissing)
  const lines = (current ?? '').split(/\r?\n/)
  const missing = IGNORED_ENTRIES.filter((entry) => !lines.includes(entry))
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
