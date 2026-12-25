import { describe, expect, it } from 'vitest'
import { buildTaskXml } from './windows-task-xml'

function getArguments(program: string, args: string[]): string | undefined {
  return buildTaskXml({ program, args }, 'S-1-5-21').match(/<Arguments>(.*)<\/Arguments>/)?.[1]
}

describe('windows task xml', () => {
  it('starts the program without a window', () => {
    const xml = buildTaskXml({ program: 'C:\\my node\\node.exe', args: ['watch'] }, 'S-1-5-21')

    expect(xml).toContain('<Command>%WINDIR%\\System32\\conhost.exe</Command>')
    expect(xml).toContain(
      '<Arguments>--headless &quot;C:\\my node\\node.exe&quot; &quot;watch&quot;</Arguments>',
    )
  })

  it('keeps the program running without admin rights', () => {
    const xml = buildTaskXml({ program: 'node', args: [] }, 'S-1-5-21')

    expect(xml).toMatch(/<LogonTrigger>\s*<Enabled>true<\/Enabled>\s*<UserId>S-1-5-21<\/UserId>/)
    expect(xml).toContain('<Interval>PT5M</Interval>')
    expect(xml).not.toContain('<Duration>')
    expect(xml).toContain('<MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>')
    expect(xml).toContain('<DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>')
    expect(xml).toContain('<StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>')
    expect(xml).toContain('<ExecutionTimeLimit>PT0S</ExecutionTimeLimit>')
    expect(xml).toContain('<LogonType>InteractiveToken</LogonType>')
    expect(xml).toContain('<RunLevel>LeastPrivilege</RunLevel>')
  })

  it('escapes arguments for Windows and for XML', () => {
    expect(getArguments('node', ['D:\\my hub\\'])).toContain('&quot;D:\\my hub\\\\&quot;')
    expect(getArguments('node', ['say "hi"'])).toContain('&quot;say \\&quot;hi\\&quot;&quot;')
    expect(getArguments('node', ['a\\"b'])).toContain('&quot;a\\\\\\&quot;b&quot;')
    expect(getArguments('node', ['R&D <x>'])).toContain('&quot;R&amp;D &lt;x&gt;&quot;')
    expect(getArguments('node', [''])).toBe('--headless &quot;node&quot; &quot;&quot;')
  })
})
