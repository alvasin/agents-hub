import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Command } from 'commander'
import { describe, expect, it } from 'vitest'
import { createProgram } from './program'
import { createProcessIo } from './runtime/cli-io'

// The built-in agents-hub skill teaches agents the CLI. These checks keep it in step with the
// commands, so a renamed command or option fails here instead of misleading every agent.
const SKILL_FILE = join(import.meta.dirname, '..', '..', 'skills', 'agents-hub', 'SKILL.md')

// Commands the skill leaves out on purpose: they set up or tear down the hub, which is the
// user's call, not something an agent does in the middle of a task.
// settings: machine preferences for the user, not something an agent should change.
const LEFT_OUT_COMMANDS = ['init', 'import', 'eject', 'settings', 'remote']

interface Mention {
  text: string
  words: string[]
}

function readMentions(): Mention[] {
  const skill = readFileSync(SKILL_FILE, 'utf8')
  const spans = [...skill.matchAll(/`(agents-hub [^`]+)`/g)].map((match) => match[1] ?? '')

  return spans.map((text) => ({ text, words: text.split(/\s+/).slice(1) }))
}

function findCommand(program: Command, words: string[]): Command | undefined {
  const [name, subName] = words
  const command = program.commands.find((candidate) => candidate.name() === name)
  const subcommand = command?.commands.find((candidate) => candidate.name() === subName)

  return subcommand ?? command
}

function optionNames(command: Command, program: Command): string[] {
  return [...command.options, ...program.options].map((option) => option.long ?? '')
}

describe('agents-hub skill', () => {
  const program = createProgram(createProcessIo())
  const mentions = readMentions()

  it('mentions only commands the CLI has', () => {
    const unknown = mentions.filter((mention) => findCommand(program, mention.words) === undefined)

    expect(unknown.map((mention) => mention.text)).toEqual([])
  })

  it('mentions only options its commands have', () => {
    const unknown: string[] = []
    for (const mention of mentions) {
      const command = findCommand(program, mention.words)
      if (command === undefined) {
        continue
      }

      const known = optionNames(command, program)
      const options = mention.words.flatMap((word) => word.match(/--[\w-]+/g) ?? [])
      for (const option of options) {
        if (!known.includes(option)) {
          unknown.push(`${mention.text}: ${option}`)
        }
      }
    }

    expect(unknown).toEqual([])
  })

  it('covers every command, or the command is left out on purpose', () => {
    const mentioned = new Set(mentions.map((mention) => mention.words[0]))
    const missing = program.commands
      .map((command) => command.name())
      .filter((name) => !mentioned.has(name) && !LEFT_OUT_COMMANDS.includes(name))

    expect(missing).toEqual([])
  })
})
