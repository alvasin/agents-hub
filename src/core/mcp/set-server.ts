import type { FileMcpStore, McpDefinition } from '../../adapters/shared/mcp-support'
import { hashDefinition } from './definition-hash'
import { editJson, parseJson } from './edit-json'
import { editToml, parseToml } from './edit-toml'

type Document = Record<string, unknown>

interface ConfigFormat {
  parse(text: string): unknown
  // Changes the text of one server only, or removes it when there is no definition.
  edit(
    text: string,
    serversKey: string,
    name: string,
    definition: McpDefinition | undefined,
  ): string
}

const FORMATS = {
  'toml-file': { parse: parseToml, edit: editToml },
  'json-file': { parse: parseJson, edit: editJson },
} satisfies Record<FileMcpStore['kind'], ConfigFormat>

// One mistake in the config breaks the whole agent, not just this server: Codex does not start
// with a wrong config.toml. So the text is parsed before and after the edit, and an edit that
// changes anything else is refused.
export function setServer(
  text: string,
  { kind, serversKey }: Pick<FileMcpStore, 'kind' | 'serversKey'>,
  name: string,
  definition: McpDefinition | undefined,
): string {
  const format = FORMATS[kind]
  const expected = withServer(format.parse(text), serversKey, name, definition)

  const edited = format.edit(text, serversKey, name, definition)

  const isAsExpected =
    hashDocument(format.parse(edited), serversKey) === hashDocument(expected, serversKey)
  if (!isAsExpected) {
    throw new Error(
      `Cannot change the server "${name}" without touching other settings, the file is left as is`,
    )
  }

  return edited
}

export function parseConfig(kind: FileMcpStore['kind'], text: string): unknown {
  return FORMATS[kind].parse(text)
}

export function isTable(value: unknown): value is Document {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function withServer(
  parsed: unknown,
  serversKey: string,
  name: string,
  definition: McpDefinition | undefined,
): Document {
  const document = isTable(parsed) ? parsed : {}
  const current = document[serversKey]
  const servers = isTable(current) ? { ...current } : {}

  if (definition === undefined) {
    delete servers[name]
  } else {
    servers[name] = definition
  }

  return { ...document, [serversKey]: servers }
}

// The table of servers may come and go with its last server, so an empty one means none.
function hashDocument(document: unknown, serversKey: string): string {
  if (!isTable(document)) {
    return hashDefinition(document)
  }

  return hashDefinition({ [serversKey]: {}, ...document })
}
