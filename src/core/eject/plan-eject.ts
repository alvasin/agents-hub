import { readFile, stat } from 'node:fs/promises'
import { basename, dirname, resolve } from 'node:path'
import { GENERATED_MARKER } from '../../adapters/shared/agent-files'
import { HubError } from '../../platform/errors'
import { inspectPath } from '../../platform/links/inspect'
import type { HubContext } from '../context'
import { checkInsideHome } from '../state/home-guard'
import type { ManifestEntry, ManifestHome } from '../state/manifest'
import { collectEntries } from '../sync/collect-entries'
import { classifyEntry } from '../sync/entry-state'
import { readJsonItem } from '../sync/json-item'

export type EjectChange =
  | 'copy-link'
  | 'rewrite-file'
  | 'remove-json-item'
  | 'keep-copy'
  | 'forget-adopted'
  | 'forget-missing'
  | 'keep-mcp-server'
  | 'user-modified'
  | 'unreadable-json'

export interface EjectItem {
  targetId: string
  path: string
  // Set when the entry is an MCP server inside the file.
  server?: string
  change: EjectChange
}

type EjectAction =
  | { kind: 'copy-link'; source: string }
  | { kind: 'rewrite-file'; content: string }
  | { kind: 'remove-json-item'; entry: Extract<ManifestEntry, { kind: 'json-item' }> }

export interface PlannedEntry {
  item: EjectItem
  action?: EjectAction
}

export async function planHome(
  targetId: string,
  { home, entries }: ManifestHome,
  context: HubContext,
): Promise<PlannedEntry[]> {
  // A server is only forgotten, and its file may lie next to the home.
  const changedEntries = entries.filter((entry) => entry.kind !== 'mcp-server')
  checkInsideHome(targetId, home, changedEntries)
  const planned: PlannedEntry[] = []

  for (const entry of entries) {
    planned.push(await planEntry(targetId, entry, context))
  }

  return planned
}

async function planEntry(
  targetId: string,
  entry: ManifestEntry,
  context: HubContext,
): Promise<PlannedEntry> {
  const { path } = entry
  const keep = (change: EjectChange): PlannedEntry => ({ item: { targetId, path, change } })
  const apply = (action: EjectAction): PlannedEntry => ({
    item: { targetId, path, change: action.kind },
    action,
  })

  if (entry.kind === 'mcp-server') {
    return { item: { targetId, path, server: entry.name, change: 'keep-mcp-server' } }
  }

  if (entry.kind === 'adopted') {
    return keep('forget-adopted')
  }

  if (entry.kind === 'json-item') {
    const disk = await inspectPath(path)
    if (disk.kind === 'missing') {
      return keep('forget-missing')
    }
    if (disk.kind !== 'file') {
      return keep('user-modified')
    }

    const state = await readJsonItem(entry)
    if (state.kind === 'unreadable') {
      return keep('unreadable-json')
    }
    if (state.kind !== 'present') {
      return keep('forget-missing')
    }

    return apply({ kind: 'remove-json-item', entry })
  }

  const [input] = await collectEntries([], [entry], context.os.isSamePath)
  if (input === undefined) {
    throw new Error(`No disk state collected for ${path}`)
  }

  const state = classifyEntry(input, context.os.isSamePath)
  if (state.kind === 'gone') {
    return keep('forget-missing')
  }
  if (state.kind === 'user-modified') {
    return keep('user-modified')
  }

  switch (entry.kind) {
    case 'copy':
      return keep('keep-copy')
    case 'link':
      await checkCopySource(entry.target, path)
      return apply({ kind: 'copy-link', source: entry.target })
    case 'file':
      return apply({ kind: 'rewrite-file', content: await readStandaloneText(path) })
  }
}

async function checkCopySource(source: string, path: string): Promise<void> {
  const state = await stat(source).catch(() => undefined)
  if (!state?.isDirectory()) {
    throw new HubError(
      'EJECT_SOURCE_UNAVAILABLE',
      `Cannot copy "${path}": "${source}" is not a readable directory`,
      { path, source },
    )
  }
}

async function readStandaloneText(path: string): Promise<string> {
  const text = await readFile(path, 'utf8')

  if (text.startsWith(GENERATED_MARKER)) {
    return text.replace(/^[^\r\n]*-->\r?\n\r?\n/, '')
  }
  if (basename(path) !== 'CLAUDE.md') {
    return text
  }

  const lines: string[] = []
  for (const line of text.split(/\r?\n/)) {
    if (!line.startsWith('@') || line.length === 1) {
      lines.push(line)
      continue
    }

    const source = resolve(dirname(path), line.slice(1))
    const imported = await readFile(source, 'utf8').catch((error: unknown) => {
      throw new HubError(
        'EJECT_SOURCE_UNAVAILABLE',
        `Cannot inline "${source}" in "${path}": ${String(error)}`,
        { path, source },
      )
    })
    lines.push(imported.replace(/\r?\n$/, ''))
  }

  return lines.join('\n')
}
