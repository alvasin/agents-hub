import { describe, expect, it } from 'vitest'
import { setServer } from './set-server'

const USER_CONFIG = `{
    // my theme
    "theme": "dark",
    "mcpServers": {
        // keep this note
        "mine": {
            "command": "mine"
        }, // and this one
    },
}
`

const github = { command: 'npx', args: ['server'] }

function set(text: string, definition?: Record<string, unknown>, name = 'github'): string {
  return setServer(text, { kind: 'json-file', serversKey: 'mcpServers' }, name, definition)
}

describe('a server in a JSON file', () => {
  it('adds, updates and removes a server and keeps comments and indentation', () => {
    const added = set(USER_CONFIG, github)
    const updated = set(added, { command: 'node' })
    const removed = set(updated)

    expect(added).toContain('\n        "github": {\n            "command": "npx"')
    expect(updated).toContain('"command": "node"')
    expect(updated).not.toContain('npx')
    expect(removed).not.toContain('github')
    for (const text of [added, updated, removed]) {
      expect(text).toContain('// my theme\n    "theme": "dark"')
      expect(text).toContain('// keep this note\n        "mine": {\n            "command": "mine"')
      expect(text).toContain('// and this one')
    }
  })

  it('creates the config when the file is empty', () => {
    expect(JSON.parse(set('', github))).toEqual({ mcpServers: { github } })
  })

  it('keeps Windows line endings and tabs', () => {
    const edited = set('{\r\n\t"theme": "dark"\r\n}\r\n', github)

    expect(edited.replaceAll('\r\n', '')).not.toContain('\n')
    expect(edited).toContain('\r\n\t"mcpServers": {\r\n\t\t"github"')
  })

  it('refuses a config where the edit would not take effect', () => {
    const repeatedKey = '{ "mcpServers": {}, "mcpServers": { "mine": {} } }'

    expect(() => set(repeatedKey, github)).toThrow('without touching other settings')
  })

  it('refuses a broken file', () => {
    expect(() => set('{ "theme": ', github)).toThrow('Invalid JSON')
  })
})
