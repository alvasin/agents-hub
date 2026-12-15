import { readFile } from 'node:fs/promises'
import { ignoreMissing } from '../../platform/ignore-missing'
import { writeFileAtomic } from '../../platform/write-file-atomic'

// One item the hub keeps inside a JSON file that belongs to the user, e.g. a hook in
// Claude Code's settings.json. Everything else in the file is left as it is.
export interface JsonItemAddress {
  path: string
  // Keys from the root to the array that holds the item.
  listPath: string[]
  // The item is ours when one of its string values equals the marker.
  marker: string
}

export type JsonItemState =
  | { kind: 'missing-file' }
  // The file is not valid JSON or has a non-object where the list should be.
  | { kind: 'unreadable' }
  | { kind: 'absent' }
  | { kind: 'present'; item: unknown }

type JsonObject = Record<string, unknown>

export async function readJsonItem(address: JsonItemAddress): Promise<JsonItemState> {
  const document = await readDocument(address.path)
  if (document === 'missing') {
    return { kind: 'missing-file' }
  }

  if (document === 'unreadable') {
    return { kind: 'unreadable' }
  }

  const list = findList(document, address.listPath)
  if (list === 'unreadable') {
    return { kind: 'unreadable' }
  }

  const item = list.find((element) => isOurs(element, address.marker))
  if (item === undefined) {
    return { kind: 'absent' }
  }

  return { kind: 'present', item }
}

export function isSameItem(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right)
}

// Puts the item in place of our previous one, or appends it to the list.
export async function writeJsonItem(address: JsonItemAddress, item: unknown): Promise<void> {
  const document = await readDocumentForEdit(address.path)
  const list = ensureList(document, address.listPath)

  const index = list.findIndex((element) => isOurs(element, address.marker))
  if (index === -1) {
    list.push(item)
  } else {
    list[index] = item
  }

  await writeDocument(address.path, document)
}

// Removes our item. Containers on the list path that became empty go too.
export async function removeJsonItem(address: JsonItemAddress): Promise<void> {
  const document = await readDocumentForEdit(address.path)
  const list = findList(document, address.listPath)
  if (list === 'unreadable') {
    throw new Error(`${address.path} changed shape, ${address.listPath.join('.')} is not a list`)
  }

  const remaining = list.filter((element) => !isOurs(element, address.marker))
  setAtPath(document, address.listPath, remaining)
  pruneEmpty(document, address.listPath)

  await writeDocument(address.path, document)
}

async function readDocument(path: string): Promise<JsonObject | 'missing' | 'unreadable'> {
  const text = await readFile(path, 'utf8').catch(ignoreMissing)
  if (text === undefined) {
    return 'missing'
  }

  try {
    const data: unknown = JSON.parse(text)
    if (isObject(data)) {
      return data
    }
  } catch {
    // Reported as unreadable below.
  }

  return 'unreadable'
}

async function readDocumentForEdit(path: string): Promise<JsonObject> {
  const document = await readDocument(path)

  if (document === 'missing') {
    return {}
  }

  if (document === 'unreadable') {
    throw new Error(`${path} is not a valid JSON object`)
  }

  return document
}

async function writeDocument(path: string, document: JsonObject): Promise<void> {
  await writeFileAtomic(path, `${JSON.stringify(document, null, 2)}\n`)
}

// A missing list counts as empty; anything else in its place is unreadable.
function findList(document: JsonObject, listPath: string[]): unknown[] | 'unreadable' {
  let current: unknown = document

  for (const key of listPath) {
    if (!isObject(current)) {
      return 'unreadable'
    }

    current = current[key]
    if (current === undefined) {
      return []
    }
  }

  if (!Array.isArray(current)) {
    return 'unreadable'
  }

  return current
}

function ensureList(document: JsonObject, listPath: string[]): unknown[] {
  const list = findList(document, listPath)
  if (list === 'unreadable') {
    throw new Error(`${listPath.join('.')} is not a list`)
  }

  setAtPath(document, listPath, list)

  return list
}

function setAtPath(document: JsonObject, listPath: string[], value: unknown): void {
  const parentKeys = listPath.slice(0, -1)
  const lastKey = listPath.at(-1)
  if (lastKey === undefined) {
    throw new Error('list path is empty')
  }

  let parent = document
  for (const key of parentKeys) {
    const child = parent[key]
    if (isObject(child)) {
      parent = child
    } else {
      const created: JsonObject = {}
      parent[key] = created
      parent = created
    }
  }

  parent[lastKey] = value
}

function pruneEmpty(document: JsonObject, listPath: string[]): void {
  for (let depth = listPath.length; depth > 0; depth -= 1) {
    const keys = listPath.slice(0, depth)
    const parent = getAtPath(document, keys.slice(0, -1))
    const key = keys[keys.length - 1]
    if (!isObject(parent) || key === undefined) {
      return
    }

    const value = parent[key]
    const isEmptyList = Array.isArray(value) && value.length === 0
    const isEmptyObject = isObject(value) && Object.keys(value).length === 0
    if (!isEmptyList && !isEmptyObject) {
      return
    }

    delete parent[key]
  }
}

function getAtPath(document: JsonObject, keys: string[]): unknown {
  let current: unknown = document

  for (const key of keys) {
    if (!isObject(current)) {
      return undefined
    }
    current = current[key]
  }

  return current
}

function isOurs(value: unknown, marker: string): boolean {
  if (value === marker) {
    return true
  }

  if (Array.isArray(value)) {
    return value.some((element) => isOurs(element, marker))
  }

  if (isObject(value)) {
    return Object.values(value).some((element) => isOurs(element, marker))
  }

  return false
}

function isObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
