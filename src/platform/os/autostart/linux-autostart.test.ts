import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { useTempDir } from '../../../testing/temp-dir'
import { ProcessError } from '../../run-process'
import { createLinuxAutostart } from './linux-autostart'

const tempDir = useTempDir('systemd')
const COMMAND = { program: '/usr/bin/node', args: ['/hub/main.js', 'watch'] }

// Stands in for systemctl: the real one must never run in tests.
function createFakeSystemd(configDir = tempDir()) {
  const fake = { calls: [] as string[], state: '', failing: undefined as string | undefined }

  const runner = async (program: string, args: string[]): Promise<string> => {
    const [scope, action = '', ...rest] = args
    expect([program, scope]).toEqual(['systemctl', '--user'])
    fake.calls.push([action, ...rest].join(' '))
    if (action === fake.failing) {
      throw new ProcessError({ isNotFound: false, message: 'Failed to connect to bus' })
    }

    if (action === 'enable') {
      expect(existsSync(rest.at(-1) ?? '')).toBe(true)
      fake.state = 'enabled'
    }
    if (action === 'disable') {
      fake.state = ''
    }

    return action === 'show' ? `${fake.state}\n` : ''
  }

  return Object.assign(fake, { autostart: createLinuxAutostart(configDir, runner) })
}

function findUnit(configDir = tempDir()): string {
  return readdirSync(configDir).find((name) => name.endsWith('.service')) ?? ''
}

describe('linux autostart', () => {
  it('writes the service, enables it and starts the new command at once', async () => {
    const { autostart, calls } = createFakeSystemd()

    await autostart.install(COMMAND)

    const unit = findUnit()
    expect(unit).toMatch(/^agents-hub-[0-9a-f]{32}\.service$/)
    expect(calls).toEqual([
      `enable --force ${join(tempDir(), unit)}`,
      'daemon-reload',
      `restart ${unit}`,
    ])
    expect(readFileSync(join(tempDir(), unit), 'utf8')).toContain('"/hub/main.js" "watch"')
    expect(await autostart.isInstalled()).toBe(true)
  })

  it('stops the service before it removes it, and can be repeated', async () => {
    const { autostart, calls } = createFakeSystemd()
    await autostart.install(COMMAND)
    const unit = findUnit()

    await autostart.remove()

    expect(calls.slice(-3)).toEqual([`stop ${unit}`, `disable ${unit}`, 'daemon-reload'])
    expect(findUnit()).toBe('')
    expect(await autostart.isInstalled()).toBe(false)

    calls.length = 0
    await autostart.remove()
    expect(calls).toEqual([])
  })

  it('cleans up after a service that was never enabled', async () => {
    const fake = createFakeSystemd()
    fake.failing = 'enable'
    await expect(fake.autostart.install(COMMAND)).rejects.toMatchObject({
      code: 'AUTOSTART_FAILED',
      message: 'Could not set up the autostart service: Failed to connect to bus',
    })

    await fake.autostart.remove()

    expect(fake.calls.some((call) => call.startsWith('disable'))).toBe(false)
    expect(findUnit()).toBe('')
  })

  it('does not take silence of systemd for a missing service', async () => {
    const fake = createFakeSystemd()
    await fake.autostart.install(COMMAND)
    fake.failing = 'show'

    await expect(fake.autostart.isInstalled()).rejects.toMatchObject({ code: 'AUTOSTART_FAILED' })
    await expect(fake.autostart.remove()).rejects.toMatchObject({ code: 'AUTOSTART_FAILED' })
    expect(findUnit()).not.toBe('')
  })

  it('keeps services of different config folders apart', async () => {
    const first = join(tempDir(), 'first')
    const second = join(tempDir(), 'second')
    await createFakeSystemd(first).autostart.install(COMMAND)
    await createFakeSystemd(second).autostart.install(COMMAND)

    expect(findUnit(first)).not.toBe(findUnit(second))
  })
})
