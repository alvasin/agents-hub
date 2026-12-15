import { type Command, InvalidArgumentError, Option } from 'commander'
import { loadHubConfig } from '../../core/config/load-config'
import type { SearchProviderId } from '../../core/search/search-provider'
import { createSearchProviders } from '../../core/search/search-providers'
import { type SearchOutcome, searchSkills } from '../../core/search/search-skills'
import type { CliIo } from '../cli-io'
import { createCliContext } from '../create-context'
import { showSummary, withSpinner } from '../feedback'
import { renderSearch, renderSearchWarnings } from '../output'
import { askForMissing, globalCommandOptions, isInteractive, printCommand } from '../prompts'
import { EXIT_OK, runCommand } from '../run-command'
import { addSkillSource } from './add'

const PAGE_SIZE = 10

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
            }),
        )

        if (isInteractive(io, options) && outcome.results.length > 0) {
          for (const warning of renderSearchWarnings(outcome, io.theme)) {
            io.stdout(warning)
          }

          const selected = await io.prompts.select(
            'Choose a skill to install',
            outcome.results.map((result, index) => ({
              value: String(index),
              label: `${result.skillId}  ${result.repo}${result.isInstalled ? '  installed' : ''}`,
            })),
          )
          if (selected === undefined) {
            io.stdout('Cancelled.')
            return EXIT_OK
          }

          const skill = outcome.results[Number(selected)]
          if (skill === undefined) {
            throw new Error('Invalid skill selection')
          }

          const source = skill.repo
          printCommand(io, [
            ...globalCommandOptions(options),
            'add',
            source,
            '--skills',
            skill.skillId,
          ])
          return addSkillSource(io, options, source, [skill.skillId])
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
