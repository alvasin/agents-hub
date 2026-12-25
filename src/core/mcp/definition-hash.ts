import { hashText } from '../../platform/hash'

// Agents may write the same server back with another order of keys.
export function hashDefinition(definition: unknown): string {
  return hashText(JSON.stringify(definition, sortKeys))
}

function sortKeys(_key: string, value: unknown): unknown {
  // TOML integers outside the safe range are read as bigint, which JSON cannot hold.
  if (typeof value === 'bigint') {
    return `${value}n`
  }

  const isPlainObject = typeof value === 'object' && value !== null && !Array.isArray(value)
  if (!isPlainObject) {
    return value
  }

  return Object.fromEntries(
    Object.entries(value).sort(([first], [second]) => (first < second ? -1 : 1)),
  )
}
