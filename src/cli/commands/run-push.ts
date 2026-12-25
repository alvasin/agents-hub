import type { HubContext } from '../../core/context'
import type { PushPreview } from '../../core/remote/push/preview-push'
import type { PushApproval } from '../../core/remote/push/push-approval'
import {
  pushNotConfirmed,
  remoteNotVerified,
  remotePublic,
} from '../../core/remote/push/push-errors'
import { type PushOptions, type PushOutcome, pushHub } from '../../core/remote/push/push-hub'
import type { HubError } from '../../platform/errors'
import { renderPushOutcome, renderPushPreview } from '../output/remote-output'
import type { CliIo } from '../runtime/cli-io'
import type { GlobalOptions } from '../runtime/global-options'
import { isInteractive } from '../runtime/interaction'

// Runs the push, asks what the core needs answered, and runs it again: everything is checked
// anew, and a change made while the user was reading brings the question back.
// Undefined when the user cancelled.
export async function runPush(
  context: HubContext,
  io: CliIo,
  options: GlobalOptions,
  pushOptions: PushOptions,
): Promise<PushOutcome | undefined> {
  const canAsk = isInteractive(io, options)
  let approval: PushApproval = pushOptions.approval ?? {}

  while (true) {
    // No spinner: git may ask for a password in the terminal.
    const outcome = await pushHub(context, { ...pushOptions, approval, canPrompt: canAsk })
    if (outcome.kind !== 'needs-approval') {
      return outcome
    }

    const { preview } = outcome
    if (!canAsk) {
      throw describeMissingApproval(preview)
    }

    if (approval.snapshot !== undefined) {
      io.stdout(
        io.theme.warning('The hub or the repository changed meanwhile, please check again.'),
      )
    }
    const isConfirmed = await askForApproval(preview, io)
    if (!isConfirmed) {
      io.stdout('Cancelled, nothing was sent.')
      return undefined
    }

    approval = { ...approval, snapshot: preview.snapshot }
  }
}

export function printPushOutcome(io: CliIo, outcome: PushOutcome): void {
  for (const line of renderPushOutcome(outcome, io.theme)) {
    io.stdout(line)
  }
}

function describeMissingApproval(preview: PushPreview): HubError {
  const { url, visibility, needsVisibilityConsent, unconfirmedSecrets } = preview
  const files = preview.files.map((file) => file.path)

  if (needsVisibilityConsent) {
    return visibility === 'public' ? remotePublic(url, files) : remoteNotVerified(url, files)
  }

  return pushNotConfirmed(unconfirmedSecrets)
}

async function askForApproval(preview: PushPreview, io: CliIo): Promise<boolean> {
  for (const line of renderPushPreview(preview, io.theme)) {
    io.stdout(line)
  }

  if (preview.needsVisibilityConsent) {
    const { repositoryName } = preview
    io.prompts.note(getVisibilityWarning(preview), 'Who will see this')
    const answer = await io.prompts.text(`Type the repository name (${repositoryName}) to continue`)
    if (answer?.trim() !== repositoryName) {
      return false
    }
  }

  if (preview.unconfirmedSecrets.length > 0) {
    const question =
      'Possible secrets found (marked with "!"). They will stay in the git history. Send anyway?'
    return (await io.prompts.confirm(question)) === true
  }

  return true
}

function getVisibilityWarning(preview: PushPreview): string[] {
  if (preview.visibility === 'unverified') {
    return [
      'Cannot check who can see this repository.',
      'If it is open, everyone will see the skills and secrets.',
    ]
  }

  const lines = [
    'THIS REPOSITORY IS PUBLIC',
    'Anyone on the internet will see your skills, instructions and any secrets in them.',
    'Deleting them later may not help: copies can stay with others.',
  ]
  if (preview.wasPrivate) {
    lines.push('It was private the last time you pushed.')
  }

  return lines
}
