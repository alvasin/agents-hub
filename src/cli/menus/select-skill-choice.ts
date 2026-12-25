import type { SkillChoice } from '../../core/changes/keep-skill'
import type { CliIo } from '../runtime/cli-io'

// Returns "hub" or a target id, or undefined when the user cancelled.
export function selectSkillChoice(
  io: CliIo,
  name: string,
  choices: SkillChoice[],
): Promise<string | undefined> {
  return io.prompts.select(
    `Which "${name}" should every agent use? The rest go to backups.`,
    choices.map(({ from, owners, path }) => ({
      value: from,
      label: `From ${owners.join(', ')}`,
      hint: path,
    })),
  )
}
