import { describe, it, expect, vi } from 'vitest'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const { createHandlers } = require('../claudeSubscription')

describe('subscription IPC handlers', () => {
  const provider = { id: 'p', type: 'claude_subscription', model: 'm', settings: { executablePath: '/bin/claude' } }
  function setup(overrides = {}) {
    const deps = { readConfig: () => ({ providers: [provider] }), runPreflight: vi.fn(async () => ({ executablePath: '/bin/claude', version: '2', subscriptionType: 'Any plan', email: 'hidden', organization: 'hidden' })), listModels: vi.fn(async () => [{ id: 'm', name: 'Model' }]), runTestMessage: vi.fn(async () => ({ text: 'OK', overage: true, email: 'hidden' })), ...overrides }
    return { deps, handlers: createHandlers(deps) }
  }
  it('returns only public preflight and model fields', async () => {
    const { handlers } = setup()
    expect(await handlers.preflight({ providerId: 'p' })).toEqual({ success: true, executablePath: '/bin/claude', version: '2', subscriptionType: 'Any plan' })
    expect(await handlers.listModels({ providerId: 'p' })).toEqual({ success: true, models: [{ id: 'm', name: 'Model' }] })
  })
  it('refuses missing or wrong providers before calling preflight', async () => {
    const { handlers, deps } = setup()
    expect((await handlers.preflight({ providerId: 'missing' })).success).toBe(false)
    expect(deps.runPreflight).not.toHaveBeenCalled()
  })
  it('sends a test only when requested and propagates typed errors', async () => {
    const { handlers, deps } = setup()
    expect(await handlers.testMessage({ providerId: 'p' })).toEqual({ success: true, model: 'm', text: 'OK', overage: true })
    expect(deps.runTestMessage).toHaveBeenCalledWith(expect.objectContaining({ executablePath: '/bin/claude', model: 'm' }))
    const err = Object.assign(new Error('limit'), { name: 'ClaudeSubscriptionError', code: 'usage_limit', resetsAt: 123 })
    deps.runTestMessage.mockRejectedValueOnce(err)
    expect(await handlers.testMessage({ providerId: 'p' })).toMatchObject({ success: false, errorCode: 'claude_subscription.usage_limit', resetsAt: 123 })
  })
  it('rejects concurrent tests for one provider', async () => {
    let finish
    const { handlers } = setup({ runTestMessage: () => new Promise(resolve => { finish = resolve }) })
    const first = handlers.testMessage({ providerId: 'p' })
    expect((await handlers.testMessage({ providerId: 'p' })).success).toBe(false)
    finish({ text: 'OK' })
    expect((await first).success).toBe(true)
  })
})
