import { existsSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { join, posix } from 'node:path'
import { hashText } from '../../hash'
import { ProcessError, runProcess } from '../../run-process'
import { writeFileAtomic } from '../../write-file-atomic'
import type { Autostart } from './autostart'
import { autostartFailed } from './autostart-errors'
import { buildSystemdUnit } from './systemd-unit'

type Runner = typeof runProcess

// Exists only while systemd runs the system; some containers and WSL setups do without it.
const SYSTEMD_DIR = '/run/systemd/system'

export function hasSystemd(): boolean {
  return existsSync(SYSTEMD_DIR)
}

// A service of the current user. Its file stays in our config folder, and systemd links to it.
export function createLinuxAutostart(configDir: string, runner: Runner = runProcess): Autostart {
  // All services of a user share one namespace, hence the hash of the folder.
  const id = hashText(posix.resolve(configDir)).slice(0, 32)
  const unitName = `agents-hub-${id}.service`
  const unitFile = join(configDir, unitName)

  return {
    install: async (command) => {
      await writeFileAtomic(unitFile, buildSystemdUnit(command))

      const action = 'set up the autostart service'
      await runSystemctl(runner, ['enable', '--force', unitFile], action)
      await runSystemctl(runner, ['daemon-reload'], action)
      await runSystemctl(runner, ['restart', unitName], 'start the autostart service')
    },
    remove: async () => {
      if (!existsSync(unitFile)) {
        return
      }

      const action = 'remove the autostart service'
      if ((await readUnitState(unitName, runner)) !== '') {
        // Not "disable --now": it forgets the settings of the service first, and the stop then
        // also kills a sync that is running.
        await runSystemctl(runner, ['stop', unitName], action)
        await runSystemctl(runner, ['disable', unitName], action)
      }
      await rm(unitFile, { force: true })
      await runSystemctl(runner, ['daemon-reload'], action)
    },
    isInstalled: async () => (await readUnitState(unitName, runner)) === 'enabled',
  }
}

// Empty when there is no such service. "is-enabled" would fail then, the same way as when
// systemd does not answer.
async function readUnitState(unitName: string, runner: Runner): Promise<string> {
  const args = ['show', '--property=UnitFileState', '--value', unitName]
  const output = await runSystemctl(runner, args, 'check the autostart service')

  return output.trim()
}

async function runSystemctl(runner: Runner, args: string[], action: string): Promise<string> {
  try {
    return await runner('systemctl', ['--user', ...args])
  } catch (error) {
    throw error instanceof ProcessError ? autostartFailed(action, error.message) : error
  }
}
