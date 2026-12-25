import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join, relative, sep } from 'node:path'
import { expect, it } from 'vitest'

const coreDir = import.meta.dirname
const RELATIVE_IMPORT = /from '(\.[^']+)'/g

// Biome finds circles between files. Folders can still form one, and then no module can be
// changed or understood alone.
it('has no circle between the folders of core', () => {
  expect(findCircle(readFolderImports())).toBeUndefined()
})

it('notices a circle through several folders', () => {
  const imports = new Map([
    ['agents', new Set(['skills'])],
    ['skills', new Set(['sources'])],
    ['sources', new Set(['sync'])],
    ['sync', new Set(['skills'])],
  ])

  expect(findCircle(imports)).toEqual(['skills', 'sources', 'sync', 'skills'])
})

function readFolderImports(): Map<string, Set<string>> {
  const imports = new Map<string, Set<string>>()

  for (const file of readdirSync(coreDir, { recursive: true, encoding: 'utf8' })) {
    const isCode = file.endsWith('.ts') && !file.endsWith('.test.ts')
    if (!isCode) {
      continue
    }

    const folder = getFolder(file)
    const imported = imports.get(folder) ?? new Set()
    imports.set(folder, imported)
    const text = readFileSync(join(coreDir, file), 'utf8')
    for (const [, path = ''] of text.matchAll(RELATIVE_IMPORT)) {
      const target = relative(coreDir, join(coreDir, dirname(file), path))
      const isInsideCore = !target.startsWith('..')
      if (isInsideCore && getFolder(target) !== folder) {
        imported.add(getFolder(target))
      }
    }
  }

  return imports
}

// A file right in core, such as context.ts, counts as a module of its own.
function getFolder(path: string): string {
  const [first = ''] = path.split(sep)

  return first.replace(/\.ts$/, '')
}

function findCircle(imports: Map<string, Set<string>>): string[] | undefined {
  const checked = new Set<string>()

  const visit = (folder: string, trail: string[]): string[] | undefined => {
    const start = trail.indexOf(folder)
    if (start !== -1) {
      return [...trail.slice(start), folder]
    }
    if (checked.has(folder)) {
      return undefined
    }

    for (const next of imports.get(folder) ?? []) {
      const circle = visit(next, [...trail, folder])
      if (circle !== undefined) {
        return circle
      }
    }
    checked.add(folder)

    return undefined
  }

  for (const folder of imports.keys()) {
    const circle = visit(folder, [])
    if (circle !== undefined) {
      return circle
    }
  }

  return undefined
}
