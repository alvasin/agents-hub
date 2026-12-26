import { setWorkspaceSkills } from '../config/edit-config'
import type { HubContext } from '../context'
import { getSkills } from '../skills/get-skills'
import { skillUnknown } from '../skills/skill-errors'
import { isSkillEnabled, updateSelector } from '../skills/skill-selector'
import { type SyncAfterChange, syncAfterChange } from '../sync/sync-after-change'

export async function setSkillsEnabled(
  context: HubContext,
  workspace: string | undefined,
  names: string[],
  enabled: boolean,
  now: Date,
): Promise<{ changed: string[]; sync: SyncAfterChange }> {
  const state = await getSkills(context, workspace)
  for (const name of names) {
    if (!state.skills.some((skill) => skill.name === name)) {
      throw skillUnknown(name)
    }
  }

  const changed = [...new Set(names)].filter(
    (name) => isSkillEnabled(state.selector, name) !== enabled,
  )
  if (changed.length === 0) {
    return { changed, sync: { kind: 'synced', targets: [], unavailableSources: [] } }
  }

  await setWorkspaceSkills(
    context,
    state.workspace,
    updateSelector(state.selector, changed, enabled),
  )

  return { changed, sync: await syncAfterChange(context, now) }
}
