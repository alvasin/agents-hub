import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { LOCAL_CONFIG_FILE, SHARED_CONFIG_FILE } from '../core/config/load-config'

export interface TwoAgentHub {
  hubDir: string
  claudeHome: string
  codexHome: string
}

// A hub with the skill "seo", connected to Claude Code and Codex. Nothing is synced yet.
export function createTwoAgentHub(rootDir: string): TwoAgentHub {
  const hub = {
    hubDir: join(rootDir, 'hub'),
    claudeHome: join(rootDir, 'claude'),
    codexHome: join(rootDir, 'codex'),
  }
  mkdirSync(hub.claudeHome)
  mkdirSync(hub.codexHome)
  writeSkill(join(hub.hubDir, 'skills', 'seo'), '# seo')
  writeHubConfig(hub.hubDir, 'personal: {}')
  writeFileSync(
    join(hub.hubDir, LOCAL_CONFIG_FILE),
    `targets:
  - { agent: claude-code, workspace: personal, home: ${JSON.stringify(hub.claudeHome)} }
  - { agent: codex, workspace: personal, home: ${JSON.stringify(hub.codexHome)} }
`,
  )

  return hub
}

export function writeSkill(dir: string, text: string): void {
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'SKILL.md'), text)
}

export function writeHubConfig(hubDir: string, workspace: string, sync = ''): void {
  writeFileSync(
    join(hubDir, SHARED_CONFIG_FILE),
    `version: 1\nworkspaces:\n  ${workspace}\n${sync}\n`,
  )
}
