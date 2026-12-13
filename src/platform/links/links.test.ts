import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createLogger, createMemorySink } from '../log/logger'
import { inspectPath } from './inspect'
import { linkDirectory, removeCopy, removeLink } from './link-directory'

let tempDir: string
let skillDir: string
const memory = createMemorySink()
const logger = createLogger({ scope: 'test', sinks: [memory.sink] })

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), 'agents-hub-links-'))
  skillDir = join(tempDir, 'hub', 'skills', 'seo')
  mkdirSync(skillDir, { recursive: true })
  writeFileSync(join(skillDir, 'SKILL.md'), '# seo')
  memory.records.length = 0
})

afterEach(() => {
  rmSync(tempDir, { recursive: true, force: true })
})

describe('inspectPath', () => {
  it('tells missing paths, files and folders apart', async () => {
    expect(await inspectPath(join(tempDir, 'nothing'))).toEqual({ kind: 'missing' })
    expect(await inspectPath(join(skillDir, 'SKILL.md'))).toEqual({ kind: 'file' })
    expect(await inspectPath(skillDir)).toEqual({ kind: 'directory' })
  })

  it('reports a link whose target was deleted as broken', async () => {
    const linkPath = join(tempDir, 'agent', 'skills', 'seo')
    await linkDirectory(skillDir, linkPath, logger)

    rmSync(skillDir, { recursive: true })

    expect(await inspectPath(linkPath)).toEqual({ kind: 'link', target: skillDir, isBroken: true })
  })
})

describe('linkDirectory', () => {
  it('creates a working link in a folder that does not exist yet', async () => {
    const linkPath = join(tempDir, 'agent', 'skills', 'seo')

    const method = await linkDirectory(skillDir, linkPath, logger)

    expect(method).toBe('link')
    expect(await inspectPath(linkPath)).toEqual({ kind: 'link', target: skillDir, isBroken: false })
    expect(readFileSync(join(linkPath, 'SKILL.md'), 'utf8')).toBe('# seo')
  })

  it('falls back to a copy when the link cannot be created', async () => {
    const linkPath = join(tempDir, 'agent', 'skills', 'seo')
    const failingLink = async () => {
      throw Object.assign(new Error('operation not permitted'), { code: 'EPERM' })
    }

    const method = await linkDirectory(skillDir, linkPath, logger, failingLink)

    expect(method).toBe('copy')
    expect(await inspectPath(linkPath)).toEqual({ kind: 'directory' })
    expect(readFileSync(join(linkPath, 'SKILL.md'), 'utf8')).toBe('# seo')
    expect(memory.records.some((record) => record.level === 'warn')).toBe(true)
  })

  it('does not overwrite something that is already there', async () => {
    const linkPath = join(tempDir, 'agent', 'skills', 'seo')
    mkdirSync(linkPath, { recursive: true })

    await expect(linkDirectory(skillDir, linkPath, logger)).rejects.toMatchObject({
      code: 'EEXIST',
    })
  })
})

describe('removing', () => {
  it('removes a link and keeps the skill folder it pointed to', async () => {
    const linkPath = join(tempDir, 'agent', 'skills', 'seo')
    await linkDirectory(skillDir, linkPath, logger)

    await removeLink(linkPath, logger)

    expect(await inspectPath(linkPath)).toEqual({ kind: 'missing' })
    expect(readFileSync(join(skillDir, 'SKILL.md'), 'utf8')).toBe('# seo')
  })

  it('refuses to remove a real folder as a link', async () => {
    await expect(removeLink(skillDir, logger)).rejects.toThrow('it is a directory, not a link')
    expect(existsSync(skillDir)).toBe(true)
  })

  it('refuses to remove a link as a copy, so the skill folder is never wiped', async () => {
    const linkPath = join(tempDir, 'agent', 'skills', 'seo')
    await linkDirectory(skillDir, linkPath, logger)

    await expect(removeCopy(linkPath, logger)).rejects.toThrow('it is a link, not a folder')
    expect(readFileSync(join(skillDir, 'SKILL.md'), 'utf8')).toBe('# seo')
  })
})
