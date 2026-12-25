import { describe, expect, it } from 'vitest'
import { buildSystemdUnit } from './systemd-unit'

describe('systemd unit', () => {
  it('starts at login, comes back after any end and lets a running sync finish', () => {
    const lines = buildSystemdUnit({ program: '/usr/bin/node', args: ['/hub/main.js', 'watch'] })

    expect(lines.split('\n')).toEqual(
      expect.arrayContaining([
        'ExecStart="/usr/bin/node" "/hub/main.js" "watch"',
        'Restart=always',
        'RestartSec=300',
        'StartLimitIntervalSec=0',
        'KillMode=mixed',
        'WantedBy=default.target',
      ]),
    )
  })

  it('keeps special characters of paths and variables', () => {
    const unit = buildSystemdUnit({
      program: '/my node/100%/$x/node',
      args: ['/a "b"/$HOME/c\\d'],
      env: { PATH: '/bin:/50%/$y z' },
    })

    expect(unit).toContain('ExecStart="/my node/100%%/$x/node" "/a \\"b\\"/$$HOME/c\\\\d"\n')
    expect(unit).toContain('Environment="PATH=/bin:/50%%/$y z"\n')
  })

  it('cannot be extended with a line break in a value', () => {
    const unit = buildSystemdUnit({ program: 'node', args: [], env: { PATH: 'a\nExecStartPre=b' } })

    expect(unit).toContain('Environment="PATH=a\\nExecStartPre=b"\n')
  })
})
