import { type Command, InvalidArgumentError, Option } from 'commander'
import { loadHubConfig } from '../../core/config/load-config'
import type { SearchProviderId } from '../../core/search/search-provider'
import { createSearchProviders } from '../../core/search/search-providers'
import { type SearchOutcome, searchSkills } from '../../core/search/search-skills'
import type { CliIo } from '../cli-io'
import { createCliContext } from '../create-context'
import { renderSearch } from '../output'
import { EXIT_OK, runCommand } from '../run-command'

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
    .argument('<query...>', 'words to look for')
    .description('find skills in the skills.sh catalog, or on GitHub when it is unavailable')
    .addOption(
      new Option('--provider <name>', 'ask only this provider').choices(['skills.sh', 'github']),
    )
    .option('--page <number>', `page of results, ${PAGE_SIZE} per page`, parsePage, 1)
    .action(
      runCommand<SearchCommandOptions>(io, setExitCode, async (options, args) => {
        const context = await createCliContext(options, io)
        const text = (args[0] as string[]).join(' ')
        const config = await loadHubConfig(context)
        const providers = createSearchProviders(options.provider, io.env)

        const outcome = await searchSkills({
          query: { text, page: options.page, pageSize: PAGE_SIZE },
          providers,
          installedSources: config.sources.remote,
        })

        if (options.json === true) {
          io.stdout(JSON.stringify(toJson(outcome, options.page), null, 2))
        } else {
          for (const line of renderSearch(outcome, text, options.page, io.theme)) {
            io.stdout(line)
          }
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
