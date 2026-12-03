import { describe, it, expect } from 'vitest'
import { createRequire } from 'node:module'
const { toResponsesRequest, createChatgptClient } = createRequire(import.meta.url)('../core/chatgptResponsesAdapter')
const { toOpenAIMessages } = createRequire(import.meta.url)('../messageConverter')
describe('ChatGPT Responses adapter', () => {
  it('sends the original call before its result even when the completion snapshot omits the call', async () => {
    const call = {
      type: 'function_call', id: 'fc_1', call_id: 'call_1', name: 'lookup',
      namespace: 'clankit', arguments: '{}',
    }
    const reasoning = { type: 'reasoning', id: 'rs_1', encrypted_content: 'opaque' }
    const requests = []
    const client = createChatgptClient({
      providerId: 'p',
      auth: { getAccess: async () => ({ accessToken: 'secret', resource: 'https://example.test/v1' }) },
      createSdk: () => ({ responses: { async *create(request) {
        requests.push(request)
        if (requests.length === 1) {
          yield { type: 'response.output_item.done', item: reasoning }
          yield { type: 'response.output_item.done', item: call }
          yield { type: 'response.completed', response: { output: [] } }
        } else {
          yield { type: 'response.output_text.delta', delta: 'Done' }
          yield { type: 'response.completed' }
        }
      } } }),
    })
    const messages = [{ role: 'user', content: 'Look it up' }]
    const stream = await client.chat.completions.create({ model: 'm', messages, stream: true })
    const assistant = { role: 'assistant', content: '', tool_calls: [] }
    for await (const chunk of stream) {
      const delta = chunk.choices[0].delta
      if (delta.tool_calls) assistant.tool_calls.push(...delta.tool_calls)
      if (delta.provider_items) assistant.provider_items = delta.provider_items
    }
    expect(assistant.tool_calls).toHaveLength(1)
    const continuation = [...messages, assistant, { role: 'tool', tool_call_id: assistant.tool_calls[0].id, content: 'result' }]
    await client.chat.completions.create({ model: 'm', messages: toOpenAIMessages('', continuation) })
    expect(requests[1].input.slice(1)).toEqual([
      reasoning, call, { type: 'function_call_output', call_id: 'call_1', output: 'result' },
    ])
  })

  it('restores missing calls from native assistant history without duplicating preserved calls', () => {
    const original = { type: 'function_call', call_id: 'a', name: 'lookup', namespace: 'clankit', arguments: '{}' }
    const request = toResponsesRequest({ model: 'm', messages: [{
      role: 'assistant', provider_items: [original], tool_calls: [
        { id: 'a', function: { name: 'lookup', arguments: '{}' } },
        { id: 'b', function: { name: 'lookup', arguments: '{}' } },
      ],
    }, { role: 'tool', tool_call_id: 'b', content: 'result' }] })
    expect(request.input).toEqual([
      original, { ...original, call_id: 'b' }, { type: 'function_call_output', call_id: 'b', output: 'result' },
    ])
  })

  it('preserves reasoning items and non-strict tool schemas', () => {
    const items = [{ type: 'reasoning', encrypted_content: 'opaque' }, { type: 'function_call', call_id: 'c', name: 'lookup', arguments: '{}' }]
    const result = toResponsesRequest({ model: 'm', messages: [{ role: 'system', content: 'rules' }, { role: 'assistant', provider_items: items }, { role: 'tool', tool_call_id: 'c', content: 'result' }], tools: [{ type: 'function', function: { name: 'lookup', parameters: { type: 'object', additionalProperties: true } } }] })
    expect(result.input).toEqual([...items, { type: 'function_call_output', call_id: 'c', output: 'result' }])
    expect(result.tools[0].tools[0]).toMatchObject({ strict: false, parameters: { additionalProperties: true } })
    expect(result.instructions).toBe('rules')
  })
  it('maps streaming output and reports usage errors', async () => {
    const events = async function* () { yield { type: 'response.output_text.delta', delta: 'hello' }; yield { type: 'response.failed', response: { error: { code: 'subscription_sharing_usage_limit_exceeded', message: 'limit' } } } }
    const client = createChatgptClient({ providerId: 'p', auth: { getAccess: async () => ({ accessToken: 'secret', resource: 'https://example.test/v1' }) }, createSdk: () => ({ responses: { create: async () => events() } }) })
    const stream = await client.chat.completions.create({ model: 'm', messages: [], stream: true })
    const iterator = stream[Symbol.asyncIterator]()
    expect((await iterator.next()).value.choices[0].delta.content).toBe('hello')
    await expect(iterator.next()).rejects.toMatchObject({ status: 429 })
  })

  it('keeps search hosted, renders citations, and reports full usage without adding cached tokens twice', async () => {
    const search = { type: 'web_search_call', id: 'search_1', status: 'completed' }
    const message = { type: 'message', content: [{ type: 'output_text', text: 'Answer', annotations: [
      { type: 'url_citation', url: 'https://example.test/source' },
      { type: 'url_citation', url: 'javascript:alert(1)' },
    ] }] }
    const usage = { input_tokens: 100, output_tokens: 12, input_tokens_details: { cached_tokens: 80 }, output_tokens_details: { reasoning_tokens: 2 } }
    const events = async function* () {
      yield { type: 'response.output_item.done', item: search }
      yield { type: 'response.output_text.delta', delta: 'Answer' }
      yield { type: 'response.completed', response: { output: [search, message], usage } }
    }
    const client = createChatgptClient({
      providerId: 'p',
      auth: { getAccess: async () => ({ accessToken: 'secret', resource: 'https://example.test/v1' }) },
      createSdk: () => ({ responses: { create: async request => {
        expect(request.tools.map(tool => tool.type)).toEqual(['namespace', 'web_search'])
        return events()
      } } }),
    })
    const stream = await client.chat.completions.create({
      model: 'm', messages: [], stream: true, webSearch: true,
      tools: [{ type: 'function', function: { name: 'lookup' } }],
    })
    const chunks = []
    for await (const chunk of stream) chunks.push(chunk)
    expect(chunks[0].choices[0].delta).toEqual({ web_search_call: search })
    expect(chunks[1].choices[0].delta.content).toBe('Answer')
    expect(chunks[2].choices[0].delta.content).toBe('\n\n- <https://example.test/source>')
    expect(chunks[3].choices[0]).toMatchObject({ finish_reason: 'stop', delta: { provider_items: [search, message] } })
    expect(chunks[3].usage).toMatchObject({ prompt_tokens: 100, completion_tokens: 12, prompt_tokens_details: { cached_tokens: 80 } })
    expect(toResponsesRequest({ model: 'm', webSearch: true, tool_choice: 'none' }).tools).toBeUndefined()
  })

  it('surfaces an early SSE overflow before handing the stream to the agent loop', async () => {
    const events = async function* () {
      yield { type: 'response.created' }
      yield { type: 'error', code: 'context_length_exceeded', message: 'Too much input' }
    }
    const client = createChatgptClient({
      providerId: 'p',
      auth: { getAccess: async () => ({ accessToken: 'secret', resource: 'https://example.test/v1' }) },
      createSdk: () => ({ responses: { create: async () => events() } }),
    })
    await expect(client.chat.completions.create({ model: 'm', stream: true }))
      .rejects.toMatchObject({ code: 'context_length_exceeded', status: 400 })
  })
})

it('maps mixed text and image input without changing image URLs', () => {
  const result = toResponsesRequest({ model: 'm', messages: [{ role: 'user', content: [{ type: 'text', text: 'What is this?' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,abc' } }] }] })
  expect(result.input[0].content).toEqual([{ type: 'input_text', text: 'What is this?' }, { type: 'input_image', image_url: 'data:image/png;base64,abc' }])
})
it('returns quietly when the caller aborts the stream', async () => {
  const controller = new AbortController()
  const events = async function* () { controller.abort(); throw new Error('aborted') }
  const client = createChatgptClient({ providerId: 'p', auth: { getAccess: async () => ({ accessToken: 'secret', resource: 'https://example.test/v1' }) }, createSdk: () => ({ responses: { create: async () => events() } }) })
  const stream = await client.chat.completions.create({ model: 'm', messages: [], stream: true }, { signal: controller.signal })
  const result = []
  for await (const item of stream) result.push(item)
  expect(result).toEqual([])
})
it('fails if a stream terminates without a completion event', async () => {
  const events = async function* () { yield { type: 'response.output_text.delta', delta: 'partial' } }
  const client = createChatgptClient({ providerId: 'p', auth: { getAccess: async () => ({ accessToken: 'secret', resource: 'https://example.test/v1' }) }, createSdk: () => ({ responses: { create: async () => events() } }) })
  const stream = await client.chat.completions.create({ model: 'm', messages: [], stream: true })
  const consume = async () => { for await (const item of stream) void item }
  await expect(consume()).rejects.toThrow('without response.completed')
})


describe('ChatGPT thinking effort', () => {
  const sent = async (effort, params = {}) => {
    const requests = []
    const client = createChatgptClient({
      providerId: 'p', effort,
      auth: { getAccess: async () => ({ accessToken: 'secret', resource: 'https://example.test/v1' }) },
      createSdk: () => ({ responses: { async *create(request) { requests.push(request); yield { type: 'response.completed' } } } }),
    })
    await client.chat.completions.create({ model: 'm', messages: [{ role: 'user', content: 'hi' }], ...params })
    return requests[0].reasoning
  }

  it('asks for the chosen level, and says nothing when the model default applies', async () => {
    expect(await sent('high')).toEqual({ effort: 'high' })
    expect(await sent(null)).toBeUndefined()
  })
})
