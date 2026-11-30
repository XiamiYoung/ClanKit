import { it, expect } from 'vitest'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const { classifyError } = require('../agent')
it('preserves Claude subscription error codes', () => {
  expect(classifyError(Object.assign(new Error('quota'), { name: 'ClaudeSubscriptionError', code: 'usage_limit' }))).toBe('claude_subscription.usage_limit')
})

it('provides actionable translations for every subscription error', async () => {
  const { en, zh } = await import('../../../src/i18n/index.js')
  const { ERROR_CODES } = require('../../agent/claudeSubscription/constants')
  for (const code of Object.values(ERROR_CODES)) {
    expect(en.claudeSubscription.errors[code]).toBeTruthy()
    expect(zh.claudeSubscription.errors[code]).toBeTruthy()
  }
})
