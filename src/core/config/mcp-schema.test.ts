import { describe, expect, it } from 'vitest'
import { mcpServersSchema } from './mcp-schema'

/* biome-ignore-start lint/suspicious/noTemplateCurlyInString: literal config syntax under test */
describe('MCP servers in the config', () => {
  it('reads a local and a remote server', () => {
    const servers = mcpServersSchema.parse({
      github: { command: 'npx', env: { TOKEN: '${TOKEN}' } },
      figma: { url: 'https://x.test' },
    })

    expect(servers).toEqual({
      github: { kind: 'stdio', command: 'npx', args: [], env: { TOKEN: '${TOKEN}' } },
      figma: { kind: 'remote', transport: 'http', url: 'https://x.test', headers: {} },
    })
  })

  it.each([
    ['a command and a url together', { a: { command: 'npx', url: 'https://x.test' } }],
    ['headers of a local server', { a: { command: 'npx', headers: {} } }],
    ['neither a command nor a url', { a: {} }],
    ['an unknown field', { a: { command: 'npx', cwd: '/' } }],
    ['a name that looks like an option', { '-s': { command: 'npx' } }],
    ['a name with other characters', { my_server: { command: 'npx' } }],
    ['a reserved name', { workspace: { command: 'npx' } }],
    ['a variable with a default', { a: { command: 'npx', args: ['${A:-b}'] } }],
  ])('refuses %s', (_case, servers) => {
    expect(mcpServersSchema.safeParse(servers).success).toBe(false)
  })
})
/* biome-ignore-end lint/suspicious/noTemplateCurlyInString: literal config syntax under test */
