import { chmodSync, copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { delimiter, join } from 'node:path'
import { beforeEach, expect, it } from 'vitest'
import { useTempDir } from '../src/testing/temp-dir'
import { runBuiltCli } from './built-cli'

// Stands in for "claude mcp add-json" and "claude mcp remove".
const FAKE_MCP_COMMAND = `
const { existsSync, readFileSync, writeFileSync } = require('node:fs')
const path = require('node:path').join(require('node:os').homedir(), '.claude.json')
const [action, , , name, json] = process.argv.slice(2)
const config = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : {}
config.mcpServers ??= {}
if (action === 'add-json') config.mcpServers[name] = JSON.parse(json)
else delete config.mcpServers[name]
writeFileSync(path, JSON.stringify(config))
`

const homeDir = useTempDir('e2e-mcp')
let hubDir: string
let path: string

beforeEach(() => {
  hubDir = join(homeDir(), 'hub')
  path = [join(homeDir(), 'bin'), process.env.PATH].join(delimiter)
  mkdirSync(join(homeDir(), '.claude'))
  mkdirSync(join(homeDir(), '.codex'))
  mkdirSync(join(homeDir(), '.gemini'))
  mkdirSync(join(homeDir(), '.copilot'))
  mkdirSync(join(homeDir(), '.config', 'opencode'), { recursive: true })
  installFakeClaude(join(homeDir(), 'bin'))
})

it('gives an MCP server to every agent, shows it in status and takes it back', () => {
  runCli('init', hubDir, '--no-interactive')
  const localConfig = join(hubDir, 'agents-hub.local.yaml')
  writeFileSync(localConfig, 'mcp:\n  github: { command: npx, args: [server] }\n')

  expect(runCli('status', '--hub', hubDir)).toContain('create MCP server github')
  runCli('sync', '--hub', hubDir)

  expect(readClaudeServers()).toEqual({
    github: { type: 'stdio', command: 'npx', args: ['server'], env: {} },
  })
  expect(readCodexConfig()).toContain('[mcp_servers.github]')
  expect(readGeminiConfig()).toContain('"github"')
  expect(readOpencodeConfig()).toContain('"github"')
  expect(readCopilotConfig()).toContain('"github"')
  expect(runCli('status', '--hub', hubDir)).not.toContain('MCP server')

  writeFileSync(localConfig, '')
  runCli('sync', '--hub', hubDir)

  expect(readClaudeServers()).toEqual({})
  expect(readCodexConfig()).not.toContain('github')
  expect(readGeminiConfig()).not.toContain('github')
  expect(readOpencodeConfig()).not.toContain('github')
  expect(readCopilotConfig()).not.toContain('github')
})

function runCli(...args: string[]): string {
  const result = runBuiltCli(homeDir(), args, { PATH: path })
  expect(result.stderr).toBe('')
  expect(result.exitCode).toBe(0)

  return result.stdout
}

// Windows starts only .exe files without a shell, so there "claude" is a copy of Node that runs
// the script named by its first argument, "mcp", from the working folder.
function installFakeClaude(binDir: string): void {
  mkdirSync(binDir)
  const script = join(homeDir(), 'mcp')
  writeFileSync(script, FAKE_MCP_COMMAND)

  if (process.platform === 'win32') {
    copyFileSync(process.execPath, join(binDir, 'claude.exe'))
    return
  }

  const program = join(binDir, 'claude')
  writeFileSync(program, `#!/bin/sh\nshift\nexec "${process.execPath}" "${script}" "$@"\n`)
  chmodSync(program, 0o755)
}

function readClaudeServers(): unknown {
  return JSON.parse(readFileSync(join(homeDir(), '.claude.json'), 'utf8')).mcpServers
}

function readCodexConfig(): string {
  return readFileSync(join(homeDir(), '.codex', 'config.toml'), 'utf8')
}

function readGeminiConfig(): string {
  return readFileSync(join(homeDir(), '.gemini', 'settings.json'), 'utf8')
}

function readCopilotConfig(): string {
  return readFileSync(join(homeDir(), '.copilot', 'mcp-config.json'), 'utf8')
}

function readOpencodeConfig(): string {
  return readFileSync(join(homeDir(), '.config', 'opencode', 'opencode.json'), 'utf8')
}
