import { describe, it, expect, vi, afterEach } from 'vitest'
import { createRequire } from 'node:module'
import { fakeSdk, tick, PRO } from './fakeSdk'

const require = createRequire(import.meta.url)
const { checkAccount, checkInit, checkVersion, runPreflight, listModels } = require('../preflight')

const failure = code => expect.objectContaining({ name: 'ClaudeSubscriptionError', code })
// A file that certainly exists stands in for the installed program.
const executablePath = process.execPath
const getVersion = async () => '2.1.332 (Claude Code)'

afterEach(() => vi.useRealTimers())

describe('checkAccount', () => {
  it('accepts a subscription', () => {
    expect(() => checkAccount(PRO)).not.toThrow()
    expect(() => checkAccount({ ...PRO, apiKeySource: 'none' })).not.toThrow()
  })

  it.each(['Claude Max', 'Claude Team', 'Claude Enterprise', 'A plan added later'])('accepts any plan name: %s', subscriptionType => {
    expect(() => checkAccount({ ...PRO, subscriptionType })).not.toThrow()
  })

  it.each([
    ['an empty answer', {}],
    ['no answer', null],
    ['another API provider', { ...PRO, apiProvider: 'bedrock' }],
    ['an API key next to the plan', { ...PRO, apiKeySource: 'ANTHROPIC_API_KEY' }],
    ['an API key without a plan', { apiProvider: 'firstParty', apiKeySource: '/login managed key' }],
  ])('rejects %s', (_, info) => {
    expect(() => checkAccount(info)).toThrow(failure('not_subscription'))
  })

  it('reports a signed-out program', () => {
    expect(() => checkAccount({ apiProvider: 'firstParty', tokenSource: 'none' })).toThrow(failure('not_signed_in'))
  })
})

describe('checkInit', () => {
  const init = { type: 'system', subtype: 'init', apiKeySource: 'none', tools: ['a', 'b'] }

  it('accepts the expected tools in any order', () => {
    expect(() => checkInit(init, ['b', 'a'])).not.toThrow()
  })

  it.each([
    ['an extra tool', init, ['a']],
    ['a missing tool', init, ['a', 'b', 'c']],
    ['an API key', { ...init, apiKeySource: 'ANTHROPIC_API_KEY' }, ['a', 'b']],
  ])('rejects %s', (_, message, tools) => {
    expect(() => checkInit(message, tools)).toThrow(failure('post_check_failed'))
  })
})

describe('checkVersion', () => {
  const check = text => checkVersion({ executablePath: '/x', env: {}, getVersion: async () => text })

  it('accepts the tested version and later ones', async () => {
    await expect(check('2.1.332 (Claude Code)')).resolves.toBe('2.1.332')
    await expect(check('2.2.0')).resolves.toBe('2.2.0')
    await expect(check('3.0.0')).resolves.toBe('3.0.0')
  })

  it('rejects an older version', async () => {
    await expect(check('2.1.331')).rejects.toEqual(failure('version_unsupported'))
    await expect(check('2.0.999')).rejects.toEqual(failure('version_unsupported'))
  })

  it('fails the preflight when the version cannot be read', async () => {
    await expect(check('hello')).rejects.toEqual(failure('preflight_failed'))
    await expect(checkVersion({ executablePath: '/x', env: {}, getVersion: async () => { throw new Error('spawn') } }))
      .rejects.toEqual(failure('preflight_failed'))
  })
})

describe('runPreflight', () => {
  it('returns the account without sending anything', async () => {
    const sdk = fakeSdk()
    await expect(runPreflight({ executablePath, sdk, env: {}, getVersion }))
      .resolves.toEqual({ executablePath, version: '2.1.332', subscriptionType: 'Claude Pro' })
    await tick()
    expect(sdk.sessions).toHaveLength(1)
    expect(sdk.sessions[0]).toMatchObject({ pushed: [], inputClosed: true, closed: true })
  })

  it('closes the session when the account is rejected', async () => {
    const sdk = fakeSdk({ account: { apiProvider: 'bedrock' } })
    await expect(runPreflight({ executablePath, sdk, env: {}, getVersion })).rejects.toEqual(failure('not_subscription'))
    await tick()
    expect(sdk.sessions[0]).toMatchObject({ pushed: [], inputClosed: true, closed: true })
  })

  it('wraps an SDK error', async () => {
    const sdk = fakeSdk({ accountError: new Error('boom') })
    await expect(runPreflight({ executablePath, sdk, env: {}, getVersion })).rejects.toEqual(failure('preflight_failed'))
    expect(sdk.sessions[0].closed).toBe(true)
  })

  it('gives up when the account never arrives', async () => {
    vi.useFakeTimers()
    const sdk = fakeSdk({ accountHangs: true })
    const outcome = expect(runPreflight({ executablePath, sdk, env: {}, getVersion })).rejects.toEqual(failure('preflight_failed'))
    await vi.advanceTimersByTimeAsync(30000)
    await outcome
    expect(sdk.sessions[0].closed).toBe(true)
  })

  it('does not start a session for an old version', async () => {
    const sdk = fakeSdk()
    await expect(runPreflight({ executablePath, sdk, env: {}, getVersion: async () => '2.1.1' }))
      .rejects.toEqual(failure('version_unsupported'))
    expect(sdk.sessions).toHaveLength(0)
  })
})

describe('listModels', () => {
  it('maps the models and sends nothing', async () => {
    const sdk = fakeSdk({ models: [{ value: 'haiku', displayName: 'Haiku', description: 'd' }] })
    await expect(listModels({ executablePath, sdk, env: {} })).resolves.toEqual([{ id: 'haiku', name: 'Haiku' }])
    await tick()
    expect(sdk.sessions[0]).toMatchObject({ pushed: [], inputClosed: true, closed: true })
  })
})
