import type { Autostart, AutostartCommand } from '../platform/os/autostart/autostart'
import { getOsAdapter, type OsAdapter } from '../platform/os/os-adapter'

export interface FakeAutostart extends Autostart {
  // The installed command, undefined when nothing is installed.
  command?: AutostartCommand
  // Set by a test to make install and remove fail.
  error?: Error
}

// Tests never touch the real autostart: it ignores a replaced home folder and would start the
// tool for the developer's own hub.
export function createFakeAutostart(): FakeAutostart {
  const fake: FakeAutostart = {
    install: async (command) => {
      failIfAsked(fake)
      fake.command = command
    },
    remove: async () => {
      failIfAsked(fake)
      fake.command = undefined
    },
    isInstalled: async () => fake.command !== undefined,
  }

  return fake
}

// Undefined stands for a system without autostart support.
export function createTestOs(autostart: Autostart | undefined): OsAdapter {
  const os = { ...getOsAdapter() }
  if (autostart === undefined) {
    delete os.getAutostart
    return os
  }

  return { ...os, getAutostart: () => autostart }
}

function failIfAsked(fake: FakeAutostart): void {
  if (fake.error !== undefined) {
    throw fake.error
  }
}
