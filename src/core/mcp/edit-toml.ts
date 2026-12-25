import { parse, stringify, type TomlTable } from 'smol-toml'
import type { McpDefinition } from '../../adapters/shared/mcp-support'

export function parseToml(text: string): TomlTable {
  return parse(text, { integersAsBigInt: 'asNeeded' })
}

// Replaces the tables of one server. The rest of the text, comments included, stays as it is.
export function editToml(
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

// A line inside a multi-line string may look like a header too. Then the check in setServer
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
  if (typeof servers !== 'object') {
    return false
  }

  return Object.hasOwn(servers, name)
}
