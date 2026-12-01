import { describe, it, expect } from 'vitest'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { PROVIDER_TYPE, GRANTS, ERROR_CODES } = require('../constants')
const { ClaudeSubscriptionError } = require('../errors')

describe('claude subscription constants', () => {
  it('pins the values shared with the entry points and the UI', () => {
    expect(PROVIDER_TYPE).toBe('claude_subscription')
    expect(GRANTS).toEqual({ INTERACTIVE_CHAT: 'interactive-chat', MANUAL_COMPACTION: 'manual-compaction' })
    expect(Object.values(ERROR_CODES).sort()).toEqual([
      'compaction_unsupported', 'model_unavailable', 'not_installed', 'not_permitted', 'not_signed_in',
      'not_subscription', 'overloaded', 'post_check_failed', 'preflight_failed', 'unknown', 'usage_limit',
      'version_unsupported',
    ])
    expect(Object.isFrozen(GRANTS)).toBe(true)
    expect(Object.isFrozen(ERROR_CODES)).toBe(true)
  })
})

describe('ClaudeSubscriptionError', () => {
  it('carries the code and the reset time', () => {
    const error = new ClaudeSubscriptionError(ERROR_CODES.USAGE_LIMIT, 'limit', { resetsAt: 1796058000 })
    expect(error).toBeInstanceOf(Error)
    expect([error.name, error.code, error.resetsAt, error.message])
      .toEqual(['ClaudeSubscriptionError', 'usage_limit', 1796058000, 'limit'])
  })

  it('has no reset time unless one is given', () => {
    expect(new ClaudeSubscriptionError(ERROR_CODES.UNKNOWN, 'x').resetsAt).toBeNull()
  })
})
