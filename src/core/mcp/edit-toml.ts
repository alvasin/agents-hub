import { parse, stringify, type TomlTable } from 'smol-toml'
import type { McpDefinition } from '../../adapters/mcp-support'
import { hashDefinition } from './definition-hash'

export function parseToml(text: string): TomlTable {
  return parse(text, { integersAsBigInt: 'asNeeded' })
}

// Replaces the tables of one server, or removes them when there is no definition. The rest of
// the text, comments included, stays as it is.
//
// One mistake in config.toml breaks the whole Codex, not just this server. So the text is parsed
// before and after the edit, and an edit that changes anything else is refused.
export function setTomlServer(
  text: string,
  serversKey: string,
  name: string,
  definition: McpDefinition | undefined,
): string {
  const expected = parseToml(text)
  setServer(expected, serversKey, name, definition)

  const edited = editText(text, serversKey, name, definition)

  const isAsExpected = hashParsed(edited, serversKey) === hashDocument(expected, serversKey)
  if (!isAsExpected) {
    throw new Error(
      `Cannot change the server "${name}" without touching other settings, the file is left as is`,
    )
  }

  return edited
}

function editText(
  text: string,
  serversKey: string,
  name: string,
  definition: McpDefinition | undefined,
): string {
  const lineEnd = text.includes('\r\n') ? '\r\n' : '\n'
  const { before, after } = cutServer(text, serversKey, name)

  let rendered = ''
  if (definition !== undefined) {
    rendered = stringify({ [serversKey]: { [name]: definition } }).trimEnd()
  }

  const parts = [before.trimEnd(), rendered.replaceAll('\n', lineEnd), after.trim()]
  const filledParts = parts.filter((part) => part !== '')
  if (filledParts.length === 0) {
    return ''
  }

  return `${filledParts.join(lineEnd + lineEnd)}${lineEnd}`
}

// Splits the text around the server's tables; a server that is not there would go to the end.
function cutServer(
  text: string,
  serversKey: string,
  name: string,
): { before: string; after: string } {
  const before: string[] = []
  const after: string[] = []
  let kept = before
  let isInServer = false
  // Comments and blank lines after the server's last setting belong to the next table.
  let trailing: string[] = []

  for (const line of text.split('\n')) {
    const header = parseHeader(line)
    if (header !== undefined) {
      isInServer = isServerHeader(header, serversKey, name)
      if (isInServer) {
        kept = after
      } else {
        kept.push(...trailing)
      }
      trailing = []
    }

    if (!isInServer) {
      kept.push(line)
      continue
    }

    const isSetting = header !== undefined || !/^\s*(#|$)/.test(line)
    if (isSetting) {
      trailing = []
    } else {
      trailing.push(line)
    }
  }
  kept.push(...trailing)

  return { before: before.join('\n'), after: after.join('\n') }
}

// A line inside a multi-line string may look like a header too. Then the check in setTomlServer
// refuses the edit.
function parseHeader(line: string): TomlTable | undefined {
  if (!line.trimStart().startsWith('[')) {
    return undefined
  }

  try {
    return parseToml(line.trim())
  } catch {
    return undefined
  }
}

function isServerHeader(header: TomlTable, serversKey: string, name: string): boolean {
  const servers = header[serversKey]

  return isTable(servers) && Object.hasOwn(servers, name)
}

function setServer(
  document: TomlTable,
  serversKey: string,
  name: string,
  definition: McpDefinition | undefined,
): void {
  const current = document[serversKey]
  const servers = isTable(current) ? current : {}

  if (definition === undefined) {
    delete servers[name]
  } else {
    servers[name] = definition as TomlTable
  }

  document[serversKey] = servers
}

function hashParsed(text: string, serversKey: string): string {
  return hashDocument(parseToml(text), serversKey)
}

// The table of servers comes and goes with its last server, so an empty one means none.
function hashDocument(document: TomlTable, serversKey: string): string {
  return hashDefinition({ [serversKey]: {}, ...document })
}

function isTable(value: unknown): value is TomlTable {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
