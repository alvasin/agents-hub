import type { Command } from 'commander'
import { readAutosyncStatus } from '../../core/autosync/read-autosync-status'
import { loadHubConfig } from '../../core/config/load-config'
import type { HubContext } from '../../core/context'
import { getSkills } from '../../core/skills/manage-skills'
import { findSkillLibrary, type LibrarySkill } from '../../core/skills/skill-library'
import { readManifest } from '../../core/state/manifest'
import { hasFailedTargets } from '../../core/sync/sync-after-change'
import { syncHub } from '../../core/sync/sync-hub'
import { renderAutosyncStatus } from '../output/autosync-output'
import { renderLibrarySummary, toLibraryJson } from '../output/skill-library-output'
import { renderStatus } from '../output/sync-output'
import type { CliIo } from '../runtime/cli-io'
import { createCliContext } from '../runtime/create-context'
import { EXIT_ERROR, EXIT_OK, runCommand } from '../runtime/run-command'

interface WorkspaceLibrary {
  workspace: string
  library: LibrarySkill[]
}

export function registerStatusCommand(
  program: Command,
  io: CliIo,
  setExitCode: (code: number) => void,
): void {
  program
    .command('status')
    .description('show what is connected and what is waiting for sync')
    .action(
      runCommand(io, setExitCode, async (options) => {
        const context = await createCliContext(options, io)
        const outcomes = await syncHub(context, { dryRun: true, targetIds: [], now: io.now() })
        const manifest = await readManifest(context.hubDir)
        const libraries = await findConnectedLibraries(context)
        const autosync = await readAutosyncStatus(context, await loadHubConfig(context))

        if (options.json === true) {
          const skills = libraries.map(({ workspace, library }) => ({
            workspace,
            skills: toLibraryJson(library),
          }))
          const report = { targets: outcomes, manifest, workspaces: skills, autosync }
          io.stdout(JSON.stringify(report, null, 2))
        } else {
          for (const line of renderStatus(outcomes, manifest, io.theme)) {
            io.stdout(line)
          }
          for (const line of renderLibrarySummaries(libraries)) {
            io.stdout(line)
          }
          io.stdout(renderAutosyncStatus(autosync))
        }

        return hasFailedTargets(outcomes) ? EXIT_ERROR : EXIT_OK
      }),
    )
}

// Only workspaces some agent uses: status is about what is connected.
async function findConnectedLibraries(context: HubContext): Promise<WorkspaceLibrary[]> {
  const { targets } = await loadHubConfig(context)
  const libraries: WorkspaceLibrary[] = []

  for (const workspace of new Set(targets.map((target) => target.workspace))) {
    const library = await findSkillLibrary(context, await getSkills(context, workspace))
    libraries.push({ workspace, library })
  }

  return libraries
}

function renderLibrarySummaries(libraries: WorkspaceLibrary[]): string[] {
  const lines: string[] = []

  for (const { workspace, library } of libraries) {
    const summary = renderLibrarySummary(library)
    if (summary === undefined) {
      continue
    }

    const label = libraries.length === 1 ? 'Skills' : `Skills of ${workspace}`
    lines.push(`${label}: ${summary}`)
  }

  return lines
}
