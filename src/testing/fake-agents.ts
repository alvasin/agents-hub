import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

type FakeAgent = 'claude' | 'codex'

// Kept by the fake in the home it is told to use.
export interface FakeAgentState {
  marketplaces: Record<string, string>
  plugins: string[]
  // Codex on a new computer: the settings name a marketplace, its files are not there.
  isIncomplete?: boolean
}

interface FakeMarketplace {
  source: string
  name: string
  plugins: string[]
}

export interface FakeCall {
  agent: FakeAgent
  // Values of the home variables the program was started with.
  claudeHome?: string
  codexHome?: string
  args: string
}

const STATE_FILE = 'fake-plugins.json'
const CATALOG_FILE = 'catalog.json'
const CALLS_FILE = 'calls.jsonl'

// Stands in for the plugin commands of Claude Code 2.1 and Codex 0.170: the same arguments,
// output and errors, with a catalog file instead of the network.
const FAKE_AGENT_SCRIPT = `
const { appendFileSync, existsSync, readFileSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')

const args = process.argv.slice(2)
const { CLAUDE_CONFIG_DIR: claudeHome, CODEX_HOME: codexHome } = process.env
const call = { agent: AGENT, claudeHome, codexHome, args: args.join(' ') }
appendFileSync(join(__dirname, '${CALLS_FILE}'), JSON.stringify(call) + '\\n')

const isClaude = AGENT === 'claude'
// Never os.homedir(): without these variables it leads to the developer's real agents.
const userHome = process.env.USERPROFILE ?? process.env.HOME
if (userHome === undefined) throw new Error('the test must set the home folder')
const home = (isClaude ? claudeHome : codexHome) ?? join(userHome, '.' + AGENT)
const statePath = join(home, '${STATE_FILE}')
const state = existsSync(statePath)
  ? JSON.parse(readFileSync(statePath, 'utf8'))
  : { marketplaces: {}, plugins: [] }
const catalog = JSON.parse(readFileSync(join(__dirname, '${CATALOG_FILE}'), 'utf8'))

const save = () => writeFileSync(statePath, JSON.stringify(state))
const print = (value) => console.log(JSON.stringify(value))
const fail = (message) => {
  console.error(message)
  process.exit(1)
}
const toUrl = (source) =>
  source.includes(':') ? source : 'https://github.com/' + source + '.git'

const isMarketplace = args[1] === 'marketplace'
const action = isMarketplace ? 'marketplace ' + args[2] : args[1]
const value = isMarketplace ? args[3] : args[2]
const names = Object.keys(state.marketplaces)

if (state.isIncomplete && action.endsWith('list')) {
  const lines = names.map((name) => '- \`' + name + '\` at ' + home + ': marketplace root does not contain a supported manifest')
  fail(['Error: failed to load marketplace(s):', ...lines].join('\\n'))
}

switch (action) {
  case 'marketplace list':
    if (isClaude) {
      print(names.map((name) => ({ name, source: 'github', repo: state.marketplaces[name] })))
    } else {
      const marketplaces = names.map((name) => ({
        name,
        marketplaceSource: { sourceType: 'git', source: toUrl(state.marketplaces[name]) },
      }))
      print({ marketplaces: [...marketplaces, { name: 'openai-bundled' }] })
    }
    break
  case 'marketplace add': {
    const found = catalog.find((marketplace) => marketplace.source === value)
    if (found === undefined) fail('Error: repository not found: ' + value)
    state.marketplaces[found.name] = value
    save()
    break
  }
  case 'marketplace upgrade':
    delete state.isIncomplete
    save()
    break
  case 'list': {
    if (isClaude) {
      const own = state.plugins.map((id) => ({ id, scope: 'user', enabled: true }))
      print([...own, { id: 'verbs@builtin', scope: 'user' }, { id: 'local@market', scope: 'project' }])
    } else {
      const own = state.plugins.map((pluginId) => ({ pluginId, installed: true }))
      print({ installed: [...own, { pluginId: 'browser@openai-bundled' }], available: [] })
    }
    break
  }
  case 'install':
  case 'add': {
    const [plugin, marketplace] = value.split('@')
    const found = catalog.find((candidate) => candidate.source === state.marketplaces[marketplace])
    if (!found?.plugins.includes(plugin)) fail('Error: plugin ' + plugin + ' was not found')
    if (plugin !== 'ghost') state.plugins.push(value)
    save()
    break
  }
  default:
    fail('Error: unknown command ' + args.join(' '))
}
`

// Puts the program where an npm installation would: on Windows a .cmd shim next to a script.
export function installFakeAgent(
  binDir: string,
  agent: FakeAgent,
  catalog: FakeMarketplace[],
): void {
  mkdirSync(binDir, { recursive: true })
  writeFileSync(join(binDir, CATALOG_FILE), JSON.stringify(catalog))
  const text = `const AGENT = '${agent}'\n${FAKE_AGENT_SCRIPT}`

  if (process.platform === 'win32') {
    writeFileSync(join(binDir, `${agent}.js`), text)
    writeFileSync(
      join(binDir, `${agent}.cmd`),
      `@ECHO off\r\nendLocal & "%_prog%"  "%dp0%\\${agent}.js" %*\r\n`,
    )
    return
  }

  const program = join(binDir, agent)
  writeFileSync(program, `#!${process.execPath}\n${text}`)
  chmodSync(program, 0o755)
}

export function writeFakeState(home: string, state: FakeAgentState): void {
  writeFileSync(join(home, STATE_FILE), JSON.stringify(state))
}

export function readFakeState(home: string): FakeAgentState {
  return JSON.parse(readFileSync(join(home, STATE_FILE), 'utf8'))
}

export function readFakeCalls(binDir: string): FakeCall[] {
  const path = join(binDir, CALLS_FILE)
  if (!existsSync(path)) {
    return []
  }

  const lines = readFileSync(path, 'utf8').trim().split('\n')

  return lines.map((line) => JSON.parse(line))
}
