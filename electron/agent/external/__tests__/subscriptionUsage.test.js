// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { normalizeCodexUsage, normalizeClaudeUsage } = require('../subscriptionUsage')

describe('subscription usage', () => {
  it('maps Codex windows by duration and clamps remaining usage', () => {
    expect(normalizeCodexUsage({ rateLimits: { primary: { windowDurationMins: 10080, usedPercent: 15 }, secondary: { windowDurationMins: 300, usedPercent: 110 } } }))
      .toEqual({ fiveHour: 0, weekly: 85, fiveHourReset: null, weeklyReset: null })
  })

  it('reads Claude usage and leaves missing windows unknown', () => {
    expect(normalizeClaudeUsage({ result: 'Current session: 9% used · resets Dec 4, 2pm (Asia/Shanghai)\nCurrent week (all models): 71% used · resets Dec 6, 6pm (Asia/Shanghai)' }))
      .toEqual({ fiveHour: 91, weekly: 29, fiveHourReset: 'Dec 4, 2pm (Asia/Shanghai)', weeklyReset: 'Dec 6, 6pm (Asia/Shanghai)' })
    expect(normalizeClaudeUsage({ result: 'Unavailable' })).toEqual({ fiveHour: null, weekly: null, fiveHourReset: null, weeklyReset: null })
  })
})
