// Decides when the watcher runs sync. Pure: the time comes from outside, in milliseconds.

export interface RunTiming {
  // A change waits until nothing else has changed for this long, but not longer than maxWait.
  quiet: number
  maxWait: number
  // A run without any event: file system events may get lost, for example during sleep.
  check: number
  // After a run that found a skill still being copied, or a hub busy with another command.
  retryDelays: number[]
  // After the first, second and every later failure in a row.
  failurePauses: number[]
  // Runs that follow each other this closely may be a loop, so after the limit they pause.
  quickRunGap: number
  quickRunLimit: number
  quickRunPause: number
}

const SECOND = 1_000
const MINUTE = 60 * SECOND

export const DEFAULT_TIMING: RunTiming = {
  quiet: 2 * SECOND,
  maxWait: 30 * SECOND,
  check: 30 * MINUTE,
  retryDelays: [6 * SECOND, 15 * SECOND, 30 * SECOND],
  failurePauses: [MINUTE, 5 * MINUTE, 30 * MINUTE],
  quickRunGap: 10 * SECOND,
  quickRunLimit: 10,
  quickRunPause: 5 * MINUTE,
}

// "unsettled": the run is fine, but a skill was still being copied.
export type RunOutcome = 'done' | 'unsettled' | 'busy' | 'failed'

export interface RunSchedule {
  change?: { firstAt: number; lastAt: number }
  // A run needed without a change: the first one and repeats.
  repeatAt?: number
  checkAt: number
  pausedUntil: number
  endedAt?: number
  retryCount: number
  failureCount: number
  quickRunCount: number
}

export function createSchedule(now: number, timing: RunTiming): RunSchedule {
  return {
    repeatAt: now,
    checkAt: now + timing.check,
    pausedUntil: now,
    retryCount: 0,
    failureCount: 0,
    quickRunCount: 0,
  }
}

export function noteChange(schedule: RunSchedule, now: number): RunSchedule {
  return { ...schedule, change: { firstAt: schedule.change?.firstAt ?? now, lastAt: now } }
}

export function getNextRunAt(schedule: RunSchedule, timing: RunTiming): number {
  const { change, repeatAt, checkAt, pausedUntil } = schedule
  const dueTimes = [checkAt]
  if (repeatAt !== undefined) {
    dueTimes.push(repeatAt)
  }
  if (change !== undefined) {
    dueTimes.push(Math.min(change.lastAt + timing.quiet, change.firstAt + timing.maxWait))
  }

  return Math.max(Math.min(...dueTimes), pausedUntil)
}

export function startRun(schedule: RunSchedule, now: number, timing: RunTiming): RunSchedule {
  const { change, endedAt } = schedule
  const isCausedByChange = change !== undefined
  const isQuick = isCausedByChange && endedAt !== undefined && now - endedAt < timing.quickRunGap

  return {
    ...schedule,
    change: undefined,
    repeatAt: undefined,
    retryCount: isCausedByChange ? 0 : schedule.retryCount,
    quickRunCount: isQuick ? schedule.quickRunCount + 1 : 0,
  }
}

export function finishRun(
  schedule: RunSchedule,
  now: number,
  outcome: RunOutcome,
  timing: RunTiming,
): RunSchedule {
  const finished = { ...schedule, endedAt: now, checkAt: now + timing.check }

  switch (outcome) {
    case 'done':
      return pauseQuickRuns({ ...finished, retryCount: 0, failureCount: 0 }, now, timing)
    case 'unsettled':
      return pauseQuickRuns(planRetry({ ...finished, failureCount: 0 }, now, timing), now, timing)
    case 'busy': {
      const hasRetriesLeft = finished.retryCount < timing.retryDelays.length

      return hasRetriesLeft
        ? planRetry(finished, now, timing)
        : pauseAfterFailure(finished, now, timing)
    }
    case 'failed':
      return pauseAfterFailure(finished, now, timing)
  }
}

// Without retries left the next change or check brings the next run.
function planRetry(schedule: RunSchedule, now: number, timing: RunTiming): RunSchedule {
  const delay = timing.retryDelays[schedule.retryCount]
  if (delay === undefined) {
    return schedule
  }

  return { ...schedule, repeatAt: now + delay, retryCount: schedule.retryCount + 1 }
}

function pauseAfterFailure(schedule: RunSchedule, now: number, timing: RunTiming): RunSchedule {
  const pause = timing.failurePauses[schedule.failureCount] ?? timing.failurePauses.at(-1) ?? 0
  const pausedUntil = now + pause

  return {
    ...schedule,
    repeatAt: pausedUntil,
    pausedUntil,
    retryCount: 0,
    failureCount: schedule.failureCount + 1,
  }
}

function pauseQuickRuns(schedule: RunSchedule, now: number, timing: RunTiming): RunSchedule {
  if (schedule.quickRunCount < timing.quickRunLimit) {
    return schedule
  }

  return { ...schedule, pausedUntil: now + timing.quickRunPause, quickRunCount: 0 }
}
