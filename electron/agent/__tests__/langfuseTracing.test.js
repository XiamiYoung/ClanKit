// @vitest-environment node
import { beforeAll, afterAll, beforeEach, describe, expect, it } from 'vitest'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const { NodeSDK } = require('@opentelemetry/sdk-node')
const { InMemorySpanExporter } = require('@opentelemetry/sdk-trace-base')
const { LangfuseSpanProcessor } = require('@langfuse/otel')
const exporter = new InMemorySpanExporter()
// The real Langfuse processor is what copies session/user/tags (propagateAttributes) onto spans.
const processor = new LangfuseSpanProcessor({ exporter, exportMode: 'immediate', publicKey: 'pk', secretKey: 'sk', baseUrl: 'http://localhost:1' })
const sdk = new NodeSDK({ spanProcessors: [processor] })
let observer = {}
try { observer = require('../observability/loopObserver') } catch (err) {
  if (err.code !== 'MODULE_NOT_FOUND') throw err
}
beforeAll(() => sdk.start())
afterAll(() => sdk.shutdown())
beforeEach(() => exporter.reset())

function fixture(create, run) {
  const client = { chat: { completions: { create } } }
  return {
    config: { customModel: 'test-model', chatId: 'chat-1' },
    isOpenAI: true,
    anthropicClient: { getClient: () => client },
    async run(...args) { return run.call(this, ...args) },
  }
}
const spans = () => exporter.getFinishedSpans()
const type = s => s.attributes['langfuse.observation.type']
const output = s => JSON.parse(s.attributes['langfuse.observation.output'])

describe('real loop tracing adapter', () => {
  it('preserves streamed events and connects generations and tools to one agent', async () => {
    const chunks = [{ choices: [{ delta: { content: 'done' } }] }, { choices: [], usage: { prompt_tokens: 12, completion_tokens: 3 } }]
    const loop = fixture(async () => ({ async *[Symbol.asyncIterator]() { yield* chunks } }), async function (_m, _a, _s, emit) {
      const stream = await this.anthropicClient.getClient().chat.completions.create({ model: 'test-model', messages: [] })
      const received = []
      for await (const chunk of stream) received.push(chunk)
      expect(received).toEqual(chunks)
      emit({ type: 'tool_call', name: 'file_operation', toolCallId: 't1', input: { operation: 'write' } })
      emit({ type: 'tool_result', name: 'file_operation', toolCallId: 't1', result: { success: true } })
      return 'done'
    })
    observer.instrumentLoop(loop, { agentId: 'agent-1' })
    const forwarded = []
    expect(await loop.run([], [], [], c => forwarded.push(c))).toBe('done')
    await processor.forceFlush()
    expect(forwarded).toHaveLength(2)
    const root = spans().find(s => type(s) === 'agent')
    const children = spans().filter(s => type(s) !== 'agent')
    expect(children).toHaveLength(2)
    expect(children.every(s => s.spanContext().traceId === root.spanContext().traceId && s.parentSpanContext.spanId === root.spanContext().spanId)).toBe(true)
    const generation = children.find(s => type(s) === 'generation')
    expect(output(generation)).toMatchObject({ role: 'assistant', content: 'done' })
    expect(JSON.parse(generation.attributes['langfuse.observation.usage_details'])).toMatchObject({ input: 12, output: 3 })
  })

  it('records failed requests individually and does not repeat agent work', async () => {
    let attempts = 0
    const loop = fixture(async () => { if (++attempts === 1) throw new Error('provider unavailable'); return { choices: [{ message: { content: 'ok' } }] } }, async function () {
      const client = this.anthropicClient.getClient()
      try { await client.chat.completions.create({ model: 'test-model' }) } catch {}
      await client.chat.completions.create({ model: 'test-model' })
      return 'ok'
    })
    observer.instrumentLoop(loop, {})
    await loop.run([], [], [], () => {})
    await processor.forceFlush()
    expect(attempts).toBe(2)
    const generations = spans().filter(s => type(s) === 'generation')
    expect(generations).toHaveLength(2)
    expect(generations.filter(s => s.attributes['langfuse.observation.level'] === 'ERROR')).toHaveLength(1)
  })

  it('preserves synchronous Anthropic streams and finalMessage methods', async () => {
    const final = { content: [{ type: 'text', text: 'hello' }], usage: { input_tokens: 5, output_tokens: 2, cache_read_input_tokens: 7 } }
    const raw = { marker: 42, async finalMessage() { expect(this.marker).toBe(42); return final }, async *[Symbol.asyncIterator]() {
      yield { type: 'message_start', message: { usage: final.usage } }
      yield { type: 'content_block_delta', delta: { type: 'text_delta', text: 'hello' } }
      yield { type: 'message_delta', usage: { output_tokens: 2 } }
    } }
    const client = { messages: { stream: () => raw } }
    const loop = { config: {}, anthropicClient: { getClient: () => client }, async run() {
      const stream = client.messages.stream({ model: 'claude-test', messages: [] })
      expect(stream.then).toBeUndefined()
      for await (const _event of stream) { /* Consume the real stream contract. */ }
      expect(await stream.finalMessage()).toBe(final)
      return 'hello'
    } }
    observer.instrumentLoop(loop, {})
    await loop.run([], [], [], () => {})
    await processor.forceFlush()
    expect(spans().filter(s => type(s) === 'generation')).toHaveLength(1)
    expect(output(spans().find(s => type(s) === 'generation'))).toMatchObject({ role: 'assistant', content: [{ type: 'text', text: 'hello' }] })
  })

  it('keeps concurrent runs isolated and marks unfinished tools', async () => {
    const make = id => fixture(async () => ({}), async function (_m, _a, _s, emit) {
      emit({ type: 'tool_call', name: 'file_operation', toolCallId: 'same-id', input: { path: id } })
      await new Promise(r => setTimeout(r, 5))
      return id
    })
    const a = make('a'), b = make('b')
    observer.instrumentLoop(a, { agentId: 'a' }); observer.instrumentLoop(b, { agentId: 'b' })
    await Promise.all([a.run([], [], [], () => {}), b.run([], [], [], () => {})])
    await processor.forceFlush()
    const roots = spans().filter(s => type(s) === 'agent')
    expect(new Set(roots.map(s => s.spanContext().traceId)).size).toBe(2)
    expect(spans().filter(s => type(s) === 'tool').every(s => s.attributes['langfuse.observation.level'] === 'WARNING')).toBe(true)
  })

  it('does not duplicate child tool events and records structured tool failures', async () => {
    const loop = fixture(async () => ({}), async function (_m, _a, _s, emit) {
      emit({ type: 'tool_call', subagentId: 'child', toolCallId: 'child-1', name: 'file_operation' })
      emit({ type: 'tool_call', toolCallId: 'own', name: 'file_operation' })
      emit({ type: 'tool_result', toolCallId: 'own', result: { isError: true, content: [{ text: 'Error: denied' }] } })
      return ''
    })
    observer.instrumentLoop(loop, {})
    await loop.run([], [], [], () => {})
    await processor.forceFlush()
    const tools = spans().filter(s => type(s) === 'tool')
    expect(tools).toHaveLength(1)
    expect(tools[0].attributes['langfuse.observation.level']).toBe('ERROR')
  })

  it('redacts credential fields, known secrets, and binary payloads without changing input', () => {
    const input = { apiKey: 'secret-key', text: 'Bearer secret-key', source: { type: 'base64', data: 'AAAA' }, nested: { secretKey: 'other-secret' } }
    expect(observer.sanitize(input, ['secret-key'])).toEqual({ apiKey: '[REDACTED]', text: 'Bearer [REDACTED]', source: { type: 'base64', data: '[BINARY OMITTED]' }, nested: { secretKey: '[REDACTED]' } })
    expect(input.source.data).toBe('AAAA')
    expect(JSON.parse(observer.sanitize('{"smtp":{"password":"mail-secret"},"authorization":"Bearer hidden"}'))).toEqual({ smtp: { password: '[REDACTED]' }, authorization: '[REDACTED]' })
  })

  it('captures Gemini usage and tool requests from non-streaming responses', async () => {
    const client = { models: { async generateContent() { return {
      candidates: [{ content: { parts: [{ functionCall: { name: 'file_operation', args: { operation: 'read' } } }] } }],
      usageMetadata: { promptTokenCount: 17, candidatesTokenCount: 4 },
    } } } }
    const loop = { config: {}, isGoogle: true, geminiClient: { getClient: () => client }, async run() {
      const response = await client.models.generateContent({ model: 'gemini-test', contents: [] })
      return response.candidates.length
    } }
    observer.instrumentLoop(loop, {})
    expect(await loop.run([], [], [], () => {})).toBe(1)
    await processor.forceFlush()
    const generation = spans().find(s => type(s) === 'generation')
    expect(JSON.parse(generation.attributes['langfuse.observation.usage_details'])).toEqual({ input: 17, output: 4 })
    expect(output(generation).content[0].parts[0].functionCall.name).toBe('file_operation')
  })

  it('propagates streaming failures and closes the failed generation', async () => {
    const error = new Error('stream interrupted')
    const loop = fixture(async () => ({ async *[Symbol.asyncIterator]() { yield { choices: [] }; throw error } }), async function () {
      for await (const _chunk of await this.anthropicClient.getClient().chat.completions.create({ model: 'test-model' })) { /* Consume. */ }
    })
    observer.instrumentLoop(loop, {})
    await expect(loop.run([], [], [], () => {})).rejects.toBe(error)
    await processor.forceFlush()
    expect(spans()).toHaveLength(2)
    expect(spans().every(s => s.attributes['langfuse.observation.level'] === 'ERROR')).toBe(true)
  })

  it('closes a partially consumed stream and records cancellation separately', async () => {
    const loop = fixture(async () => ({ async *[Symbol.asyncIterator]() { yield { choices: [{ delta: { content: 'partial' } }] }; yield { choices: [] } } }), async function () {
      for await (const _chunk of await this.anthropicClient.getClient().chat.completions.create({ model: 'test-model' })) { this.stopped = true; break }
      return 'partial'
    })
    observer.instrumentLoop(loop, {})
    expect(await loop.run([], [], [], () => {})).toBe('partial')
    await processor.forceFlush()
    expect(spans().filter(s => s.attributes['langfuse.observation.level'] === 'WARNING')).toHaveLength(2)
    const root = spans().find(s => type(s) === 'agent')
    expect(JSON.parse(root.attributes['langfuse.observation.metadata.outcome'])).toBe('cancelled')
  })
})

describe('generation output format', () => {
  // Langfuse builds the Sessions conversation from standard assistant messages, so the final answer
  // and tool calls must be recorded in the provider's wire format (not as a custom `text` field).
  it('records an OpenAI answer as a standard assistant message', () => {
    expect(observer.buildGenerationOutput({ text: 'Done.', toolCalls: [], usage: {}, stopReason: 'stop' }, 'openai'))
      .toEqual({ role: 'assistant', content: 'Done.', finish_reason: 'stop' })
  })

  it('merges streamed OpenAI tool-call fragments into complete calls', () => {
    const toolCalls = [
      { index: 0, id: 'call_1', type: 'function', function: { name: 'file_operation', arguments: '' } },
      { index: 0, type: 'function', function: { arguments: '{"operation": ' } },
      { index: 0, type: 'function', function: { arguments: '"write"}' } },
      { index: 1, id: 'call_2', type: 'function', function: { name: 'file_operation', arguments: '{}' } },
    ]
    const out = observer.buildGenerationOutput({ text: '', toolCalls, usage: {} }, 'openai')
    expect(out.content).toBeNull()
    expect(out.tool_calls).toEqual([
      { id: 'call_1', type: 'function', function: { name: 'file_operation', arguments: '{"operation": "write"}' } },
      { id: 'call_2', type: 'function', function: { name: 'file_operation', arguments: '{}' } },
    ])
  })

  it('keeps whole non-streaming OpenAI tool calls separate', () => {
    const call = id => ({ id, type: 'function', function: { name: 't', arguments: '{}' } })
    const out = observer.buildGenerationOutput({ text: '', toolCalls: [call('a'), call('b')], usage: {} }, 'openai')
    expect(out.tool_calls.map(c => c.id)).toEqual(['a', 'b'])
  })

  it('assembles streamed Anthropic text and tool_use blocks, matching partial JSON by block index', () => {
    const toolCalls = [
      { type: 'text', text: '' },
      { type: 'tool_use', id: 'toolu_1', name: 'file_operation', input: {} },
      { index: 1, partial_json: '{"operation":' },
      { index: 1, partial_json: ' "read"}' },
    ]
    const out = observer.buildGenerationOutput({ text: 'Reading.', toolCalls, usage: {}, stopReason: 'tool_use' }, 'anthropic')
    expect(out).toEqual({
      role: 'assistant',
      content: [
        { type: 'text', text: 'Reading.' },
        { type: 'tool_use', id: 'toolu_1', name: 'file_operation', input: { operation: 'read' } },
      ],
      stop_reason: 'tool_use',
    })
  })

  it('keeps unparseable Anthropic tool input instead of dropping it, and prefers complete content', () => {
    const broken = [{ type: 'tool_use', id: 't', name: 'x', input: {} }, { index: 0, partial_json: '{"a":' }]
    expect(observer.buildGenerationOutput({ text: '', toolCalls: broken, usage: {} }, 'anthropic').content[0].input).toEqual({ partial_json: '{"a":' })
    const content = [{ type: 'text', text: 'whole' }]
    expect(observer.buildGenerationOutput({ text: 'ignored', toolCalls: [], content, usage: {} }, 'anthropic').content).toBe(content)
  })

  it('leaves the Gemini output shape unchanged', () => {
    const state = { text: 'x', toolCalls: [], content: [{ parts: [] }], usage: {}, stopReason: 'STOP' }
    expect(observer.buildGenerationOutput(state, 'google')).toEqual({ text: 'x', toolCalls: [], content: [{ parts: [] }], stopReason: 'STOP' })
  })
})

describe('skill calls', () => {
  const meta = (span, key) => JSON.parse(span.attributes[`langfuse.observation.metadata.${key}`])
  it('names load_skill nodes skill:<id> with the reason, and summarizes skills on the run', async () => {
    const loop = fixture(async () => ({}), async function (_m, _a, _s, emit) {
      this.loadedSkills = new Map([['pre', 'x'], ['pdf', 'y']])
      emit({ type: 'text', text: 'The user wants a PDF, ' })
      emit({ type: 'text', text: 'so I need the pdf skill.' })
      emit({ type: 'tool_call', toolCallId: 's1', name: 'load_skill', input: { skill_id: 'pdf' } })
      emit({ type: 'tool_result', toolCallId: 's1', result: { success: true } })
      emit({ type: 'tool_call', toolCallId: 's2', name: 'load_skill', input: { skill_id: 'nope' } })
      emit({ type: 'tool_result', toolCallId: 's2', result: { success: false, error: 'not found' } })
      emit({ type: 'tool_call', toolCallId: 'f1', name: 'file_operation', input: {} })
      emit({ type: 'tool_result', toolCallId: 'f1', result: { success: true } })
      return 'ok'
    })
    observer.instrumentLoop(loop, {})
    await loop.run([], [], [{ id: 'pdf' }, 'pre', { id: 'nope' }], () => {})
    await processor.forceFlush()
    const tools = spans().filter(s => type(s) === 'tool')
    expect(tools.map(s => s.name).sort()).toEqual(['file_operation', 'skill:nope', 'skill:pdf'])
    const pdf = tools.find(s => s.name === 'skill:pdf')
    expect(meta(pdf, 'skillId')).toBe('pdf')
    expect(meta(pdf, 'tool')).toBe('load_skill')
    expect(meta(pdf, 'reason')).toBe('The user wants a PDF, so I need the pdf skill.')
    expect(tools.find(s => s.name === 'skill:nope').attributes['langfuse.observation.level']).toBe('ERROR')
    expect(tools.find(s => s.name === 'file_operation').attributes['langfuse.observation.metadata.reason']).toBeUndefined()
    const root = spans().find(s => type(s) === 'agent')
    expect(meta(root, 'skillsAvailable')).toEqual(['pdf', 'pre', 'nope'])
    expect(meta(root, 'skillsLoaded')).toEqual(['pdf', 'nope'])
    expect(meta(root, 'skillCallCount')).toBe(2)
    expect(meta(root, 'skillsPreloaded')).toEqual(['pre'])
  })
})

describe('trace attributes', () => {
  const prompts = { userAgentName: 'Alice', groupChatContext: { agentName: 'Clank', otherParticipants: [] } }
  it('builds session, user and tags from the chat context', () => {
    const attrs = observer.buildTraceAttributes({ mode: 'productivity', customModel: 'm1', chatTitle: 'Plan trip', _scenario: 's' }, prompts, 'chat-1')
    expect(attrs).toEqual({ userId: 'testUser', sessionId: 'chat-1', tags: ['mode:professional', 'agent:Clank', 'persona:Alice', 'model:m1', 'chat:Plan trip', 'scenario:s'] })
  })
  it('maps chat mode to roleplay, marks group chats, and lets explicit attributes win', () => {
    const group = { groupChatContext: { agentName: 'A', otherParticipants: [{ id: 'b' }] } }
    expect(observer.buildTraceAttributes({ mode: 'chat' }, group, 'c').tags).toEqual(['mode:roleplay', 'agent:A', 'group'])
    expect(observer.buildTraceAttributes({ traceAttributes: { sessionId: 'eval:x', userId: 'u' } }, null, 'c')).toMatchObject({ sessionId: 'eval:x', userId: 'u' })
    expect(observer.buildTraceAttributes({}, null, null)).toEqual({ userId: 'testUser', tags: [] })
  })
  it('caps long values to the Langfuse limits', () => {
    const attrs = observer.buildTraceAttributes({ chatTitle: 'x'.repeat(500) }, null, 'y'.repeat(500))
    expect(attrs.tags[0].length).toBe(200)
    expect(attrs.sessionId.length).toBe(200)
  })
  it('stamps session, user and tags on the run root (Langfuse propagates them to the whole trace)', async () => {
    const loop = fixture(async () => ({}), async () => '')
    loop.config.mode = 'productivity'
    observer.instrumentLoop(loop, {})
    await loop.run([], [], [], () => {}, null, prompts)
    await processor.forceFlush()
    const root = spans().find(s => type(s) === 'agent')
    expect(root.attributes['session.id']).toBe('chat-1')
    expect(root.attributes['user.id']).toBe('testUser')
    expect(String(root.attributes['langfuse.trace.tags'])).toContain('mode:professional')
    expect(String(root.attributes['langfuse.trace.tags'])).toContain('agent:Clank')
  })
})

describe('generation sink', () => {
  const create = async () => ({ choices: [{ message: { content: 'ok' } }], usage: { prompt_tokens: 20, completion_tokens: 4, prompt_cache_hit_tokens: 8 } })
  const call = async function () {
    await this.anthropicClient.getClient().chat.completions.create({ model: 'test-model', messages: [{ role: 'user', content: 'hi' }] })
    return 'ok'
  }

  it('receives model input and usage', async () => {
    const records = []
    observer.setGenerationSink(record => records.push(record))
    const loop = fixture(create, call)
    observer.instrumentLoop(loop, { agentId: 'writer' })
    await loop.run([], [], [], () => {})
    observer.setGenerationSink(null)
    expect(records).toHaveLength(1)
    expect(records[0]).toMatchObject({ provider: 'openai', model: 'test-model', agentId: 'writer', usage: { input: 20, output: 4 }, cachedInput: 8, error: null })
    expect(records[0].input.messages[0].content).toBe('hi')
    expect(records[0].durationMs).toBeGreaterThanOrEqual(0)
  })

  it('a throwing sink does not change the model result', async () => {
    observer.setGenerationSink(() => { throw new Error('sink broke') })
    const loop = fixture(create, call)
    observer.instrumentLoop(loop, {})
    await expect(loop.run([], [], [], () => {})).resolves.toBe('ok')
    observer.setGenerationSink(null)
  })
})

describe('generation sink usage request', () => {
  const stream = [{ choices: [{ delta: { content: 'ok' } }] }, { choices: [], usage: { prompt_tokens: 30, completion_tokens: 2 } }]
  const drive = async options => {
    const records = []
    const sent = []
    const seen = []
    observer.setGenerationSink(record => records.push(record), options)
    const loop = fixture(async params => {
      sent.push(params)
      const chunks = params.stream_options?.include_usage ? stream : stream.slice(0, 1)
      return { async *[Symbol.asyncIterator]() { yield* chunks } }
    }, async function () {
      const result = await this.anthropicClient.getClient().chat.completions.create({ model: 'test-model', stream: true, messages: [] })
      for await (const chunk of result) seen.push(chunk)
      return 'ok'
    })
    observer.instrumentLoop(loop, {})
    await loop.run([], [], [], () => {})
    observer.setGenerationSink(null)
    return { records, sent, seen }
  }

  it('records usage while the app sees the same stream as without it', async () => {
    const { records, sent, seen } = await drive({ requestUsage: true })
    expect(sent[0].stream_options).toEqual({ include_usage: true })
    expect(records[0].usage).toEqual({ input: 30, output: 2 })
    expect(seen).toEqual([{ choices: [{ delta: { content: 'ok' } }] }])
  })

  it('leaves the request alone unless asked', async () => {
    const { sent } = await drive()
    expect(sent[0].stream_options).toBeUndefined()
  })
})
