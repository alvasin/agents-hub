import { join } from 'node:path'
import { getAdapter } from '../../adapters/registry'
import type { HubConfig, Target } from '../config/load-config'
import type { HubContext } from '../context'
import type { Skill } from '../skills/skill'
import type { Manifest } from '../state/manifest'
import { isRecorded } from '../state/manifest-updates'
import { hasHome, resolveTargetHome } from '../state/target-home'
import type { ImportPlan, KeptVersion } from './import-plan'
import { createInstructionScan, planInstructions } from './plan-instructions'
import { createSkillScan, findSkills, planSkills } from './plan-skills'

export async function planImport(
  context: HubContext,
  config: HubConfig,
  hubSkills: Skill[],
  targets: Target[],
  manifest: Manifest,
  // Skill name -> the version the user chose.
  keptVersions: ReadonlyMap<string, KeptVersion>,
): Promise<ImportPlan> {
  const plan: ImportPlan = { items: [], skipped: [], conflicts: [] }
  const instructionScan = await createInstructionScan(context, config, plan)
  const skillScan = createSkillScan(context, config, hubSkills, plan)

  for (const target of targets) {
    const adapter = getAdapter(target.agent)
    const home = resolveTargetHome(target.home, adapter, context)
    if (!(await hasHome(home))) {
      continue
    }

    const { isSamePath } = context.os
    const recorded = (path: string) => isRecorded(manifest, target.id, home, path, isSamePath)
    const base = { targetId: target.id, home, workspace: target.workspace }
    const { instructionsFile, skillsDir: agentSkillsDir, agentSkillsDirs } = adapter.importLayout

    if (instructionsFile !== undefined) {
      const path = join(home, instructionsFile)
      if (!recorded(path)) {
        await planInstructions({ ...base, original: path }, instructionScan)
      }
    }

    const agentOwnDirs = (agentSkillsDirs ?? []).map((dir) => join(home, dir))
    const isAgentOwn = (path: string) => agentOwnDirs.some((dir) => isSamePath(dir, path))
    const isSkipped = (path: string) => recorded(path) || isAgentOwn(path)
    await findSkills(base, join(home, agentSkillsDir), isSkipped, skillScan)
  }

  await planSkills(skillScan, keptVersions)

  return plan
}

export function pickInstructions(plan: ImportPlan): ImportPlan {
  return {
    items: plan.items.filter((item) => item.kind === 'instructions'),
    skipped: plan.skipped.filter((skip) => skip.reason === 'file-exists'),
    conflicts: [],
  }
}
