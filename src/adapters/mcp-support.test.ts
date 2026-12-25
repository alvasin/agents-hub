import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { getOsAdapter } from '../platform/os/os-adapter'
import { claudeCodeMcp } from './claude-code-mcp'
import { codexMcp } from './codex-mcp'
import type { McpServer } from './mcp-support'

const homeDir = join('/users', 'me')

function stdio(fields: Partial<Extract<McpServer, { kind: 'stdio' }>>): McpServer {
  return { kind: 'stdio', command: 'npx', args: [], env: {}, ...fields }
}

function remote(fields: Partial<Extract<McpServer, { kind: 'remote' }>>): McpServer {
  return { kind: 'remote', transport: 'http', url: 'https://x.test', headers: {}, ...fields }
}

/* biome-ignore-start lint/suspicious/noTemplateCurlyInString: literal config syntax under test */
describe('Codex MCP servers', () => {
  it('passes variables by name and other values as they are', () => {
    const server = stdio({ args: ['-y'], env: { TOKEN: '${TOKEN}', LEVEL: 'info' } })

    expect(codexMcp.translate(server)).toEqual({
      kind: 'supported',
      definition: { command: 'npx', args: ['-y'], env_vars: ['TOKEN'], env: { LEVEL: 'info' } },
    })
  })

  it('sorts headers into the fields Codex has for them', () => {
    const server = remote({
      headers: { Authorization: 'Bearer ${TOKEN}', 'X-Key': '${KEY}', 'X-Mode': 'fast' },
    })

    expect(codexMcp.translate(server)).toEqual({
      kind: 'supported',
      definition: {
        url: 'https://x.test',
        bearer_token_env_var: 'TOKEN',
        env_http_headers: { 'X-Key': 'KEY' },
        http_headers: { 'X-Mode': 'fast' },
      },
    })
  })

  it.each([
    ['a variable in the command', stdio({ command: '${BIN}' })],
    ['a variable in the arguments', stdio({ args: ['--key=${KEY}'] })],
    ['a variable under another name', stdio({ env: { API_KEY: '${TOKEN}' } })],
    ['a variable inside a value', stdio({ env: { TOKEN: 'x-${TOKEN}' } })],
    ['a variable in the url', remote({ url: 'https://x.test/${ID}' })],
    ['a variable inside a header', remote({ headers: { 'X-Key': 'key ${KEY}' } })],
    ['an sse server', remote({ transport: 'sse' })],
  ])('refuses %s', (_case, server) => {
    expect(codexMcp.translate(server).kind).toBe('unsupported')
  })
})

describe('Claude Code MCP servers', () => {
  const { isSamePath } = getOsAdapter()

  function findPlace(home: string, configDir?: string) {
    const environment = { homeDir, env: { CLAUDE_CONFIG_DIR: configDir } }
    const store = claudeCodeMcp.findStore({ home, environment, isSamePath })
    if (store.kind !== 'json-with-command') {
      throw new Error('Claude Code servers are changed by its command')
    }

    return { path: store.path, configDir: store.env.CLAUDE_CONFIG_DIR }
  }

  it('finds the file next to the default home', () => {
    const home = join(homeDir, '.claude')

    expect(findPlace(home)).toEqual({ path: join(homeDir, '.claude.json'), configDir: undefined })
    expect(findPlace(home, '/other').configDir).toBeUndefined()
  })

  it('finds the file inside a home that is set explicitly', () => {
    const work = join(homeDir, '.claude-work')
    const usual = join(homeDir, '.claude')

    expect(findPlace(work)).toEqual({ path: join(work, '.claude.json'), configDir: work })
    expect(findPlace(usual, usual)).toEqual({ path: join(usual, '.claude.json'), configDir: usual })
  })

  it('keeps variables for Claude Code to read', () => {
    expect(claudeCodeMcp.translate(remote({ headers: { A: 'Bearer ${T}' } }))).toEqual({
      kind: 'supported',
      definition: { type: 'http', url: 'https://x.test', headers: { A: 'Bearer ${T}' } },
    })
  })
})
/* biome-ignore-end lint/suspicious/noTemplateCurlyInString: literal config syntax under test */
