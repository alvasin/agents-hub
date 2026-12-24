import { describe, expect, it } from 'vitest'
import {
  createSchedule,
  finishRun,
  getNextRunAt,
  noteChange,
  type RunOutcome,
  type RunSchedule,
  startRun,
  DEFAULT_TIMING as TIMING,
} from './schedule-runs'

const SECOND = 1_000
const MINUTE = 60 * SECOND

// A schedule after the first run, which ended at 0.
function createIdleSchedule(): RunSchedule {
  return run(createSchedule(0, TIMING), 0, 'done')
}

function run(schedule: RunSchedule, now: number, outcome: RunOutcome): RunSchedule {
  return finishRun(startRun(schedule, now, TIMING), now, outcome, TIMING)
}

describe('run schedule', () => {
  it('runs at once after the start and then only checks every half an hour', () => {
    expect(getNextRunAt(createSchedule(0, TIMING), TIMING)).toBe(0)
    expect(getNextRunAt(createIdleSchedule(), TIMING)).toBe(30 * MINUTE)
  })

  it('waits for two seconds of silence after a change', () => {
    let schedule = noteChange(createIdleSchedule(), 60 * SECOND)
    schedule = noteChange(schedule, 61 * SECOND)

    expect(getNextRunAt(schedule, TIMING)).toBe(63 * SECOND)
  })

  it('does not wait longer than 30 seconds when changes never stop', () => {
    let schedule = createIdleSchedule()
    for (let second = 60; second < 120; second += 1) {
      schedule = noteChange(schedule, second * SECOND)
    }

    expect(getNextRunAt(schedule, TIMING)).toBe(90 * SECOND)
  })

  it('keeps a change that came during a run for one more run', () => {
    let schedule = startRun(createIdleSchedule(), 60 * SECOND, TIMING)
    schedule = noteChange(schedule, 61 * SECOND)
    schedule = finishRun(schedule, 65 * SECOND, 'done', TIMING)

    expect(getNextRunAt(schedule, TIMING)).toBe(63 * SECOND)
  })

  it('pauses longer after every failure, and a change does not shorten the pause', () => {
    let schedule = createIdleSchedule()
    let now = 60 * SECOND

    for (const pause of [1, 5, 30, 30]) {
      schedule = noteChange(run(schedule, now, 'failed'), now + SECOND)
      expect(getNextRunAt(schedule, TIMING)).toBe(now + pause * MINUTE)
      now += pause * MINUTE
    }

    schedule = run(schedule, now, 'done')
    schedule = run(schedule, now, 'failed')
    expect(getNextRunAt(schedule, TIMING)).toBe(now + MINUTE)
  })

  it('looks at a skill that is still being copied a few more times', () => {
    let schedule = createIdleSchedule()
    let now = 60 * SECOND

    for (const delay of [6, 15, 30]) {
      schedule = run(schedule, now, 'unsettled')
      expect(getNextRunAt(schedule, TIMING)).toBe(now + delay * SECOND)
      now += delay * SECOND
    }

    schedule = run(schedule, now, 'unsettled')
    expect(getNextRunAt(schedule, TIMING)).toBe(now + 30 * MINUTE)
  })

  it('tries a busy hub again soon and treats it as a failure when it stays busy', () => {
    let schedule = createIdleSchedule()
    let now = 60 * SECOND

    for (const delay of [6 * SECOND, 15 * SECOND, 30 * SECOND, MINUTE]) {
      schedule = run(schedule, now, 'busy')
      expect(getNextRunAt(schedule, TIMING)).toBe(now + delay)
      now += delay
    }
  })

  it('pauses after ten runs in a row that follow each other closely', () => {
    let schedule = createIdleSchedule()
    let now = 0

    for (let count = 0; count < 10; count += 1) {
      schedule = noteChange(schedule, now)
      now = getNextRunAt(schedule, TIMING)
      schedule = run(schedule, now, 'done')
    }

    expect(now).toBe(20 * SECOND)
    expect(getNextRunAt(noteChange(schedule, now), TIMING)).toBe(now + 5 * MINUTE)
  })
})
