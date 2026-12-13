import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { expandPath, type PathEnvironment, resolvePath } from './paths'

const homeDir = resolve('/home/user')
const environment: PathEnvironment = {
  homeDir,
  env: { CODEX_HOME: resolve('/custom/codex'), APPDATA: resolve('/appdata') },
}

describe('paths', () => {
  it('expands the home directory', () => {
    expect(expandPath('~', environment)).toBe(homeDir)
    expect(expandPath('~/.codex', environment)).toBe(join(homeDir, '.codex'))
    expect(expandPath('~\\.codex', environment)).toBe(join(homeDir, '.codex'))
  })

  it('does not treat a tilde inside a name as home', () => {
    expect(expandPath('~backup/file', environment)).toBe('~backup/file')
  })

  it('expands variables in all supported forms', () => {
    const codexHome = environment.env.CODEX_HOME
    const appData = environment.env.APPDATA
    expect(expandPath('$CODEX_HOME/skills', environment)).toBe(`${codexHome}/skills`)
    // biome-ignore lint/suspicious/noTemplateCurlyInString: literal config syntax under test
    expect(expandPath('${CODEX_HOME}/skills', environment)).toBe(`${codexHome}/skills`)
    expect(expandPath('%APPDATA%/Codex', environment)).toBe(`${appData}/Codex`)
  })

  it('fails with a clear message for an unknown variable', () => {
    expect(() => expandPath('$MISSING/skills', environment)).toThrow(
      expect.objectContaining({
        code: 'PATH_VARIABLE_NOT_SET',
        message: 'Environment variable "MISSING" used in path "$MISSING/skills" is not set',
      }),
    )
  })

  it('resolves relative paths against the base directory', () => {
    const hubDir = resolve('/hub')
    expect(resolvePath('skills', hubDir, environment)).toBe(join(hubDir, 'skills'))
    expect(resolvePath('~/.claude', hubDir, environment)).toBe(join(homeDir, '.claude'))
  })
})
