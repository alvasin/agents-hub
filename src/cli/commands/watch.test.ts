import { mkdirSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import packageJson from '../../../package.json' with { type: 'json' }
import { getOsAdapter } from '../../platform/os/os-adapter'
import { useTempDir } from '../../testing/temp-dir'
import { readInstalledVersion } from './watch'

const tempDir = useTempDir('installed-version')

function writePackage(dir: string, name: string, version: string): void {
  mkdirSync(join(dir, 'dist'), { recursive: true })
  writeFileSync(join(dir, 'dist', 'main.js'), '')
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name, version }))
}

it('sees a new version that is installed into another folder behind the same link', async () => {
  const { linkType } = getOsAdapter()
  const link = join(tempDir(), 'installed')
  const script = join(link, 'dist', 'main.js')
  writePackage(join(tempDir(), 'old'), packageJson.name, '1.0.0')
  writePackage(join(tempDir(), 'new'), packageJson.name, '1.1.0')

  symlinkSync(join(tempDir(), 'old'), link, linkType)
  expect(await readInstalledVersion(script)).toBe('1.0.0')

  unlinkSync(link)
  expect(await readInstalledVersion(script)).toBeUndefined()

  symlinkSync(join(tempDir(), 'new'), link, linkType)
  expect(await readInstalledVersion(script)).toBe('1.1.0')
})

it('does not take the version of a project the tool is installed in', async () => {
  const toolDir = join(tempDir(), 'node_modules', 'agents-hub')
  writePackage(tempDir(), 'some-project', '5.0.0')
  writePackage(toolDir, packageJson.name, '1.0.0')

  rmSync(join(toolDir, 'package.json'))

  expect(await readInstalledVersion(join(toolDir, 'dist', 'main.js'))).toBeUndefined()
})
