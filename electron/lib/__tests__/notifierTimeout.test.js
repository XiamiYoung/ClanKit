// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const { _resolveSummaryTimeout } = require('../notifier')

const external = { utilityModel: { provider: 'cx', model: 'm' }, providers: [{ id: 'cx', type: 'codex' }] }

describe('notification summary time limit', () => {
  it('is longer when an external tool writes the summary', () => {
    expect(_resolveSummaryTimeout({})).toBe(30000)
    expect(_resolveSummaryTimeout(external)).toBe(120000)
  })

  it('keeps the limit the user set', () => {
    expect(_resolveSummaryTimeout({ ...external, notifications: { summaryTimeoutMs: 45000 } })).toBe(45000)
  })
})
