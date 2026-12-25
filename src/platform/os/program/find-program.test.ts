import { chmodSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { useTempDir } from '../../../testing/temp-dir'
import { findUnixProgram } from './unix-program'
import { findWindowsProgram } from './windows-program'

const tempDir = useTempDir('program')
const isWindows = process.platform === 'win32'

describe.runIf(isWindows)('programs on Windows', () => {
  it('starts an .exe directly', async () => {
    writeFileSync(join(tempDir(), 'codex.exe'), '')

    expect(await findWindowsProgram('codex', `C:\\missing;"${tempDir()}"`)).toEqual({
      file: join(tempDir(), 'codex.exe'),
      leadingArgs: [],
    })
  })

  it.each([
    ['npm', 'endLocal & "%_prog%"  "%dp0%\\node_modules\\codex\\bin\\codex.js" %*'],
    ['pnpm', '  node  "%~dp0\\node_modules\\codex\\bin\\codex.js" %*'],
  ])('starts the script behind a shim of %s without the shim', async (_manager, line) => {
    const scriptDir = join(tempDir(), 'node_modules', 'codex', 'bin')
    mkdirSync(scriptDir, { recursive: true })
    writeFileSync(join(scriptDir, 'codex.js'), '')
    writeFileSync(join(tempDir(), 'codex.cmd'), `@ECHO off\r\n${line}\r\n`)

    expect(await findWindowsProgram('codex', tempDir())).toEqual({
      file: process.execPath,
      leadingArgs: [join(scriptDir, 'codex.js')],
    })
  })

  it('does not guess what another command file starts', async () => {
    writeFileSync(join(tempDir(), 'codex.cmd'), 'call something %*\r\n')

    await expect(findWindowsProgram('codex', tempDir())).rejects.toMatchObject({
      code: 'PROGRAM_NOT_STARTABLE',
    })
  })

  it('finds nothing outside PATH', async () => {
    expect(await findWindowsProgram('codex', undefined)).toBeUndefined()
    expect(await findWindowsProgram('codex', tempDir())).toBeUndefined()
  })
})

describe.skipIf(isWindows)('programs on Unix', () => {
  it('finds an executable file and skips others', async () => {
    const plainDir = join(tempDir(), 'plain')
    const binDir = join(tempDir(), 'bin')
    for (const dir of [plainDir, binDir]) {
      mkdirSync(dir)
      writeFileSync(join(dir, 'codex'), '')
    }
    chmodSync(join(plainDir, 'codex'), 0o644)
    chmodSync(join(binDir, 'codex'), 0o755)

    expect(await findUnixProgram('codex', `${plainDir}:${binDir}`)).toEqual({
      file: join(binDir, 'codex'),
      leadingArgs: [],
    })
    expect(await findUnixProgram('codex', plainDir)).toBeUndefined()
  })
})
