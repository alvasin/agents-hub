import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { useTempDir } from '../../testing/temp-dir'
import { createTestLogger, type TestLogger } from '../../testing/test-context'
import { getOsAdapter } from '../os/os-adapter'
import { inspectPath } from './inspect'
import { type LinkOptions, linkDirectory, removeCopy, removeLink } from './link-directory'

const tempDir = useTempDir('links')
let skillDir: string
let linkPath: string
let testLogger: TestLogger
let options: LinkOptions

beforeEach(() => {
  skillDir = join(tempDir(), 'hub', 'skills', 'seo')
  linkPath = join(tempDir(), 'agent', 'skills', 'seo')
  mkdirSync(skillDir, { recursive: true })
  writeFileSync(join(skillDir, 'SKILL.md'), '# seo')
  testLogger = createTestLogger()
  options = { linkType: getOsAdapter().linkType, logger: testLogger.logger }
})

describe('inspectPath', () => {
  it('tells missing paths, files and folders apart', async () => {
    expect(await inspectPath(join(tempDir(), 'nothing'))).toEqual({ kind: 'missing' })
    expect(await inspectPath(join(skillDir, 'SKILL.md'))).toEqual({ kind: 'file' })
    expect(await inspectPath(skillDir)).toEqual({ kind: 'directory' })
  })

  it('reports a link whose target was deleted as broken', async () => {
    await linkDirectory(skillDir, linkPath, options)

    rmSync(skillDir, { recursive: true })

    expect(await inspectPath(linkPath)).toEqual({ kind: 'link', target: skillDir, isBroken: true })
  })
})

describe('linkDirectory', () => {
  it('creates a working link in a folder that does not exist yet', async () => {
    const result = await linkDirectory(skillDir, linkPath, options)

    expect(result).toEqual({ method: 'link' })
    expect(await inspectPath(linkPath)).toEqual({ kind: 'link', target: skillDir, isBroken: false })
    expect(readFileSync(join(linkPath, 'SKILL.md'), 'utf8')).toBe('# seo')
  })

  it('falls back to a copy when the link cannot be created', async () => {
    const failingLink = async () => {
      throw Object.assign(new Error('operation not permitted'), { code: 'EPERM' })
    }

    const result = await linkDirectory(skillDir, linkPath, { ...options, createLink: failingLink })

    expect(result).toEqual({ method: 'copy', reason: 'EPERM' })
    expect(await inspectPath(linkPath)).toEqual({ kind: 'directory' })
    expect(readFileSync(join(linkPath, 'SKILL.md'), 'utf8')).toBe('# seo')
    expect(testLogger.messages('warn')).toHaveLength(1)
  })

  it('does not overwrite something that is already there', async () => {
    mkdirSync(linkPath, { recursive: true })

    await expect(linkDirectory(skillDir, linkPath, options)).rejects.toMatchObject({
      code: 'EEXIST',
    })
  })
})

describe('removing', () => {
  it('removes a link and keeps the skill folder it pointed to', async () => {
    await linkDirectory(skillDir, linkPath, options)

    await removeLink(linkPath, testLogger.logger)

    expect(await inspectPath(linkPath)).toEqual({ kind: 'missing' })
    expect(readFileSync(join(skillDir, 'SKILL.md'), 'utf8')).toBe('# seo')
  })

  it('refuses to remove a real folder as a link', async () => {
    await expect(removeLink(skillDir, testLogger.logger)).rejects.toThrow(
      'it is a directory, not a link',
    )
    expect(existsSync(skillDir)).toBe(true)
  })

  it('refuses to remove a link as a copy, so the skill folder is never wiped', async () => {
    await linkDirectory(skillDir, linkPath, options)

    await expect(removeCopy(linkPath, testLogger.logger)).rejects.toThrow(
      'it is a link, not a folder',
    )
    expect(readFileSync(join(skillDir, 'SKILL.md'), 'utf8')).toBe('# seo')
  })
})

describe('inspectPath under a file', () => {
  it('reports a path inside a file as missing on every OS', async () => {
    const filePath = join(tempDir(), 'not-a-folder')
    writeFileSync(filePath, '')

    expect(await inspectPath(join(filePath, 'child'))).toEqual({ kind: 'missing' })
  })
})
