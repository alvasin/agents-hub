import type { SkillSelector } from '../config/config-schema'

export function isSkillEnabled(selector: SkillSelector, name: string): boolean {
  if (selector === '*') {
    return true
  }

  if (Array.isArray(selector)) {
    return selector.includes(name)
  }

  return !selector.exclude.includes(name)
}

export function updateSelector(
  selector: SkillSelector,
  names: string[],
  enabled: boolean,
): SkillSelector {
  if (selector === '*') {
    return enabled ? '*' : { exclude: [...new Set(names)] }
  }

  if (Array.isArray(selector)) {
    return enabled
      ? [...new Set([...selector, ...names])]
      : selector.filter((name) => !names.includes(name))
  }

  const exclude = enabled
    ? selector.exclude.filter((name) => !names.includes(name))
    : [...new Set([...selector.exclude, ...names])]

  return exclude.length === 0 ? '*' : { exclude }
}
