import { type Command, InvalidArgumentError, Option } from 'commander'
import { loadHubConfig } from '../../core/config/load-config'
import type { SearchProviderId } from '../../core/search/search-provider'
import { createSearchProviders } from '../../core/search/search-providers'
import { type FoundSkill, type SearchOutcome, searchSkills } from '../../core/search/search-skills'
import type { OsAdapter } from '../../platform/os/os-adapter'
import { renderSearch, renderSearchWarnings } from '../output/search-output'
import type { CliIo } from '../runtime/cli-io'
import { createCliContext } from '../runtime/create-context'
import { showSummary, withSpinner } from '../runtime/feedback'
import type { GlobalOptions } from '../runtime/global-options'
import { askForMissing, isInteractive } from '../runtime/interaction'
import { globalCommandOptions, printCommand } from '../runtime/print-command'
import { EXIT_OK, runCommand } from '../runtime/run-command'
import { addSkillSource } from './add'

const PAGE_SIZE = 10
const DESCRIPTION_WIDTH = 70

interface SearchCommandOptions {
  provider?: SearchProviderId
  page: number
}

export function registerSearchCommand(
  program: Command,
  io: CliIo,
  setExitCode: (code: number) => void,
): void {
  program
    .command('search')
    .argument('[query...]', 'words to look for')
    .description('find skills in the skills.sh catalog, or on GitHub when it is unavailable')
    .addOption(
      new Option('--provider <name>', 'ask only this provider').choices(['skills.sh', 'github']),
    )
    .option('--page <number>', `page of results, ${PAGE_SIZE} per page`, parsePage, 1)
    .action(
      runCommand<SearchCommandOptions>(io, setExitCode, async (options, args) => {
        let words = args[0] as string[]
        if (words.length === 0) {
          const answer = await askForMissing(io, options, undefined, 'query')
          if (answer === undefined) {
            return EXIT_OK
          }

          words = answer.trim().split(/\s+/)
          const command = [...globalCommandOptions(options), 'search', ...words]
          if (options.provider !== undefined) {
            command.push('--provider', options.provider)
          }
          if (options.page !== 1) {
            command.push('--page', String(options.page))
          }
          printCommand(io, command)
        }

        const text = words.join(' ')
        const context = await createCliContext(options, io)
        const config = await loadHubConfig(context)
        const providers = createSearchProviders(options.provider, io.env)

        const provider = providers[0]?.id ?? 'skills'
        const outcome = await withSpinner(
          io,
          options,
          { start: `Searching ${provider}`, success: 'Search complete', failure: 'Search failed' },
          () =>
            searchSkills({
              query: { text, page: options.page, pageSize: PAGE_SIZE },
              providers,
              installedSources: config.sources.remote,
              rawGithubUrl: io.env.AGENTS_HUB_RAW_GITHUB_URL,
            }),
        )

        if (isInteractive(io, options) && outcome.results.length > 0) {
          for (const warning of renderSearchWarnings(outcome, io.theme)) {
            io.stdout(warning)
          }

          return chooseSkill(io, options, outcome.results, context.os)
        }

        if (options.json === true) {
          io.stdout(JSON.stringify(toJson(outcome, options.page), null, 2))
        } else {
          showSummary(io, options, renderSearch(outcome, text, options.page, io.theme), 'Search')
        }

        return EXIT_OK
      }),
    )
}

function parsePage(value: string): number {
  const page = Number(value)
  if (!Number.isInteger(page) || page < 1) {
    throw new InvalidArgumentError('expected a positive whole number')
  }

  return page
}

function toJson(outcome: SearchOutcome, page: number) {
  return {
    provider: outcome.provider,
    failed: outcome.failed,
    page,
    hasNextPage: outcome.hasNextPage,
    results: outcome.results,
  }
}

export async function chooseSkill(
  io: CliIo,
  options: GlobalOptions,
  results: FoundSkill[],
  os: OsAdapter,
): Promise<number> {
  while (true) {
    const selected = await io.prompts.select(
      'Choose a skill to install',
      results.map((result, index) => ({
        value: String(index),
        label: `${result.skillId}  ${result.repo}${result.isInstalled ? '  installed' : ''}`,
        hint: result.description === undefined ? undefined : truncate(result.description),
      })),
    )
    if (selected === undefined) {
      io.stdout('Cancelled.')
      return EXIT_OK
    }

    const skill = results[Number(selected)]
    if (skill === undefined) {
      throw new Error('Invalid skill selection')
    }

    showSkillCard(io, skill)
    const action = await chooseAction(io, skill, os)
    if (action === undefined) {
      io.stdout('Cancelled.')
      return EXIT_OK
    }

    if (action === 'back') {
      continue
    }

    printCommand(io, [
      ...globalCommandOptions(options),
      'add',
      skill.repo,
      '--skills',
      skill.skillId,
    ])
    return addSkillSource(io, options, skill.repo, [skill.skillId])
  }
}

function showSkillCard(io: CliIo, skill: FoundSkill): void {
  io.prompts.note(
    [
      ...wrapDescription(skill.description ?? 'No description available.'),
      '',
      `Repository: ${skill.repo}`,
      `Installs: ${skill.installs?.toLocaleString('en-US') ?? 'unknown'}`,
      `URL: ${skill.url}`,
    ],
    skill.skillId,
  )
}

async function chooseAction(
  io: CliIo,
  skill: FoundSkill,
  os: OsAdapter,
): Promise<'install' | 'back' | undefined> {
  while (true) {
    const action = await io.prompts.select('Choose an action', [
      { value: 'install', label: 'Install' },
      { value: 'open', label: 'Open on GitHub' },
      { value: 'back', label: 'Back to results' },
    ])
    if (action === 'open') {
      os.openUrl(skill.url)
      continue
    }

    if (action === undefined || action === 'back' || action === 'install') {
      return action
    }

    throw new Error('Invalid action selection')
  }
}

function truncate(description: string): string {
  const text = description.replaceAll(/\s+/g, ' ').trim()
  if (text.length > DESCRIPTION_WIDTH) {
    return `${text.slice(0, DESCRIPTION_WIDTH - 1)}…`
  }

  return text
}

function wrapDescription(description: string): string[] {
  const words = description.trim().split(/\s+/)
  const lines: string[] = []
  let line = ''

  for (const word of words) {
    if (line.length > 0 && line.length + word.length + 1 > DESCRIPTION_WIDTH) {
      lines.push(line)
      line = ''
    }

    line = line ? `${line} ${word}` : word
  }

  if (line) {
    lines.push(line)
  }

  return lines
}
