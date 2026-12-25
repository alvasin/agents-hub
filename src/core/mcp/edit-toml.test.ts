import { describe, expect, it } from 'vitest'
import { parseToml } from './edit-toml'
import { setServer } from './set-server'

const USER_CONFIG = `# my settings
model = "gpt" # the fast one

[projects.'c:\\work']
trust_level = "trusted"

# keep this note
[mcp_servers.mine]
command = "mine"
`

const github = { command: 'npx', args: ['-y', 'server'], env: { LEVEL: 'info' } }

function set(text: string, definition?: Record<string, unknown>, name = 'github'): string {
  return setServer(text, { kind: 'toml-file', serversKey: 'mcp_servers' }, name, definition)
}

function readServer(text: string, name = 'github'): unknown {
  return (parseToml(text).mcp_servers as Record<string, unknown> | undefined)?.[name]
}

describe('a server in a TOML file', () => {
  it('adds a server and leaves the text before it byte for byte', () => {
    const edited = set(USER_CONFIG, github)

    expect(edited.startsWith(USER_CONFIG)).toBe(true)
    expect(readServer(edited)).toEqual(github)
  })

  it('returns the original text after adding and removing', () => {
    expect(set(set(USER_CONFIG, github))).toBe(USER_CONFIG)
    expect(set(set('', github))).toBe('')
  })

  it('updates a server between other tables and keeps their comments', () => {
    const text = `${set(USER_CONFIG, github)}
# added by Codex
[mcp_servers.foo]
command = "echo"
`

    const edited = set(text, { command: 'node', args: [] })

    expect(readServer(edited)).toEqual({ command: 'node', args: [] })
    expect(edited).toContain('# keep this note\n[mcp_servers.mine]')
    expect(edited).toContain('# added by Codex\n[mcp_servers.foo]\ncommand = "echo"')
  })

  it('does not mix up servers whose names start the same way', () => {
    const text = set(set('', github), { command: 'other' }, 'github-work')

    expect(readServer(set(text), 'github-work')).toEqual({ command: 'other' })
  })

  it('keeps Windows line endings', () => {
    const edited = set(USER_CONFIG.replaceAll('\n', '\r\n'), github)

    expect(edited.replaceAll('\r\n', '')).not.toContain('\n')
    expect(set(edited)).toBe(USER_CONFIG.replaceAll('\n', '\r\n'))
  })

  it('refuses an edit that would change other settings', () => {
    const inline = 'mcp_servers = { github = { command = "npx" }, mine = { command = "m" } }\n'
    const headerInsideText = `note = """
[mcp_servers.github]
command = "from a text"
[end]
"""
`

    expect(() => set(inline, github)).toThrow()
    expect(() => set(headerInsideText, github)).toThrow('without touching other settings')
  })

  it('refuses a broken file', () => {
    expect(() => set('model = \n', github)).toThrow('Invalid TOML')
  })
})
