import {
  applyEdits,
  type FormattingOptions,
  modify,
  type ParseError,
  parse,
  printParseErrorCode,
} from 'jsonc-parser'
import type { McpDefinition } from '../../adapters/shared/mcp-support'

// Agents accept comments and trailing commas in their JSON, so JSON.parse is too strict here.
export function parseJson(text: string): unknown {
  if (text.trim() === '') {
    return {}
  }

  const errors: ParseError[] = []
  const document: unknown = parse(text, errors, { allowTrailingComma: true })

  const [error] = errors
  if (error !== undefined) {
    throw new Error(`Invalid JSON: ${printParseErrorCode(error.error)} at offset ${error.offset}`)
  }

  return document
}

export function editJson(
  text: string,
  serversKey: string,
  name: string,
  definition: McpDefinition | undefined,
): string {
  const formattingOptions = detectFormatting(text)
  const original = text.trim() === '' ? '{}\n' : text
  const edits = modify(original, [serversKey, name], definition, { formattingOptions })

  return applyEdits(original, edits)
}

function detectFormatting(text: string): FormattingOptions {
  const indent = /^[ \t]+(?=")/m.exec(text)?.[0] ?? '  '

  return { insertSpaces: !indent.includes('\t'), tabSize: indent.length }
}
