import { describe, it, expect, vi, afterEach } from 'vitest'
import { createRequire } from 'node:module'
import { fakeSdk, tick } from './fakeSdk'

const require = createRequire(import.meta.url)
const { runTurn, runTestMessage } = require('../runTurn')

const failure = (code, extra = {}) => expect.objectContaining({ name: 'ClaudeSubscriptionError', code, ...extra })
const init = (extra = {}) => ({ type: 'system', subtype: 'init', apiKeySource: 'none', tools: [], ...extra })
const delta = value => ({ type: 'stream_event', parent_tool_use_id: null, event: { type: 'content_block_delta', delta: { type: 'text_delta', text: value } } })
const done = (extra = {}) => ({
  type: 'result', subtype: 'success', is_error: false,
  usage: { input_tokens: 2, output_tokens: 4 }, modelUsage: { m: { contextWindow: 1000 } }, ...extra,
})
const rate = info => ({ type: 'rate_limit_event', rate_limit_info: info })
const assistantError = error => ({ type: 'assistant', parent_tool_use_id: null, error, message: { id: 'e', content: [{ type: 'text', text: 'nope' }] } })
const failed = (extra = {}) => done({ is_error: true, result: 'nope', usage: {}, ...extra })
const replay = (...messages) => async function* () { yield* messages }
const never = () => new Promise(() => {})

function turn(sdk, extra = {}) {
  const chunks = []
  const promise = runTurn({
    executablePath: process.execPath, model: 'haiku', cwd: '/w', systemPrompt: 's',
    messages: [{ role: 'user', content: 'hi' }], onChunk: chunk => chunks.push(chunk),
    sdk, env: {}, getVersion: async () => '2.1.332', ...extra,
  })
  return { chunks, promise }
}

afterEach(() => vi.useRealTimers())

describe('runTurn', () => {
  it('streams the answer and returns the result', async () => {
    const sdk = fakeSdk({ script: replay(init(), delta('Hel'), delta('lo'), done()) })
    const { chunks, promise } = turn(sdk)
    await expect(promise).resolves.toEqual({
      text: 'Hello', contextWindow: 1000,
      usage: { inputTokens: 2, outputTokens: 4, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, estimated: false },
    })
    expect(chunks).toEqual([{ type: 'text', text: 'Hel' }, { type: 'text', text: 'lo' }])
    await tick()
    const [session] = sdk.sessions
    expect(session.pushed).toEqual([{ type: 'user', parent_tool_use_id: null, message: { role: 'user', content: [{ type: 'text', text: 'hi' }] } }])
    expect(session.options).toMatchObject({ model: 'haiku', systemPrompt: 's', cwd: '/w', tools: [] })
    expect(session).toMatchObject({ inputClosed: true, closed: true })
  })

  it('sends nothing when the account is rejected', async () => {
    const sdk = fakeSdk({ account: { apiProvider: 'bedrock' } })
    await expect(turn(sdk).promise).rejects.toEqual(failure('not_subscription'))
    await tick()
    expect(sdk.sessions[0]).toMatchObject({ pushed: [], inputClosed: true, closed: true })
  })

  it('does not start a session for an old program or an empty history', async () => {
    const sdk = fakeSdk()
    await expect(turn(sdk, { getVersion: async () => '2.0.0' }).promise).rejects.toEqual(failure('version_unsupported'))
    await expect(turn(sdk, { messages: [] }).promise).rejects.toEqual(failure('unknown'))
    expect(sdk.sessions).toHaveLength(0)
  })

  it('aborts when the session turns out to use an API key', async () => {
    const sdk = fakeSdk({ script: replay(init({ apiKeySource: 'ANTHROPIC_API_KEY' }), delta('x'), done()) })
    const { chunks, promise } = turn(sdk)
    await expect(promise).rejects.toEqual(failure('post_check_failed'))
    expect(chunks).toEqual([])
    expect(sdk.sessions[0].options.abortController.signal.aborted).toBe(true)
    expect(sdk.sessions[0].closed).toBe(true)
  })

  it.each([
    ['rate_limit', 'usage_limit'],
    ['authentication_failed', 'not_signed_in'],
    ['model_not_found', 'model_unavailable'],
    ['overloaded', 'overloaded'],
    ['server_error', 'unknown'],
  ])('reports %s as %s even when the result says success', async (error, code) => {
    const sdk = fakeSdk({ script: replay(init(), assistantError(error), failed()) })
    const { chunks, promise } = turn(sdk)
    await expect(promise).rejects.toEqual(failure(code))
    expect(chunks).toEqual([])
    expect(sdk.sessions[0].closed).toBe(true)
  })

  it('adds the reset time to a usage limit', async () => {
    const sdk = fakeSdk({ script: replay(init(), rate({ status: 'rejected', resetsAt: 1796058000 }), failed({ subtype: 'error_during_execution' })) })
    await expect(turn(sdk).promise).rejects.toEqual(failure('usage_limit', { resetsAt: 1796058000 }))
  })

  it('reports a stream that breaks or ends without a result', async () => {
    const broken = fakeSdk({ script: async function* () { yield init(); throw new Error('pipe closed') } })
    await expect(turn(broken).promise).rejects.toEqual(failure('unknown'))
    const short = fakeSdk({ script: replay(init(), delta('x')) })
    await expect(turn(short).promise).rejects.toEqual(failure('unknown'))
    expect(short.sessions[0].closed).toBe(true)
  })

  it('announces paid extra usage once', async () => {
    const overage = rate({ status: 'allowed', isUsingOverage: true })
    const sdk = fakeSdk({ script: replay(init(), overage, overage, done()) })
    const { chunks, promise } = turn(sdk)
    await promise
    expect(chunks).toEqual([{ type: 'subscription_overage' }])
  })

  it('gives up after 90 seconds of silence', async () => {
    vi.useFakeTimers()
    const sdk = fakeSdk({ script: async function* () { yield init(); await never() } })
    const outcome = expect(turn(sdk).promise).rejects.toEqual(failure('unknown'))
    await vi.advanceTimersByTimeAsync(89000)
    expect(sdk.sessions[0].closed).toBe(false)
    await vi.advanceTimersByTimeAsync(1000)
    await outcome
    expect(sdk.sessions[0].closed).toBe(true)
  })

  it('does nothing when already stopped', async () => {
    const sdk = fakeSdk()
    const controller = new AbortController()
    controller.abort()
    await expect(turn(sdk, { signal: controller.signal }).promise).resolves.toMatchObject({ text: '' })
    expect(sdk.sessions).toHaveLength(0)
  })

  it('sends nothing when stopped during the account check', async () => {
    const sdk = fakeSdk({ accountHangs: true })
    const controller = new AbortController()
    const { promise } = turn(sdk, { signal: controller.signal })
    await tick()
    controller.abort()
    await expect(promise).resolves.toMatchObject({ text: '' })
    await tick()
    expect(sdk.sessions[0]).toMatchObject({ pushed: [], closed: true })
  })

  it('interrupts a running turn and returns what arrived', async () => {
    const controller = new AbortController()
    const sdk = fakeSdk({
      script: async function* (session) {
        const interrupted = new Promise(resolve => { session.onInterrupt = resolve })
        yield init()
        yield delta('Part')
        await interrupted
        yield failed({ subtype: 'error_during_execution' })
      },
    })
    const { promise } = turn(sdk, { signal: controller.signal, onChunk: () => controller.abort() })
    await expect(promise).resolves.toMatchObject({ text: 'Part', usage: { estimated: true } })
    expect(sdk.sessions[0]).toMatchObject({ interrupts: 1, closed: true })
    expect(sdk.sessions[0].options.abortController.signal.aborted).toBe(false)
  })

  it('kills a turn that ignores the interrupt for 5 seconds', async () => {
    vi.useFakeTimers()
    const controller = new AbortController()
    const sdk = fakeSdk({ script: async function* () { yield init(); yield delta('Part'); await never() } })
    const { promise } = turn(sdk, { signal: controller.signal, onChunk: () => controller.abort() })
    await vi.advanceTimersByTimeAsync(5000)
    await expect(promise).resolves.toMatchObject({ text: 'Part' })
    expect(sdk.sessions[0].options.abortController.signal.aborted).toBe(true)
    expect(sdk.sessions[0].closed).toBe(true)
  })
})

describe('runTestMessage', () => {
  const test = (sdk, extra = {}) => runTestMessage({
    executablePath: process.execPath, model: 'haiku', sdk, env: {}, getVersion: async () => '2.1.332', ...extra,
  })

  it('sends one short message and returns the answer', async () => {
    const sdk = fakeSdk({ script: replay(init(), delta('OK'), done()) })
    await expect(test(sdk)).resolves.toEqual({
      text: 'OK', overage: false, contextWindow: 1000,
      usage: { inputTokens: 2, outputTokens: 4, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, estimated: false },
    })
    await tick()
    expect(sdk.sessions[0].pushed.map(m => m.message.content)).toEqual([[{ type: 'text', text: 'Reply with OK.' }]])
    expect(sdk.sessions[0].options).toMatchObject({ model: 'haiku', tools: [] })
    expect(sdk.sessions[0].options.cwd).toBeTruthy()
  })

  it('says when the message was billed as extra usage', async () => {
    const sdk = fakeSdk({ script: replay(init(), rate({ isUsingOverage: true }), delta('OK'), done()) })
    await expect(test(sdk)).resolves.toMatchObject({ overage: true })
  })

  it('reports why the subscription cannot be used', async () => {
    const sdk = fakeSdk({ script: replay(init(), rate({ status: 'rejected', resetsAt: 5 }), assistantError('rate_limit'), failed()) })
    await expect(test(sdk)).rejects.toEqual(failure('usage_limit', { resetsAt: 5 }))
  })

  it('requires a model', async () => {
    const sdk = fakeSdk()
    await expect(test(sdk, { model: '' })).rejects.toEqual(failure('model_unavailable'))
    expect(sdk.sessions).toHaveLength(0)
  })
})
