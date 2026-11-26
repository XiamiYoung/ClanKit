import { describe, it, expect } from 'vitest'
import { createRequire } from 'node:module'
const { toResponsesRequest, createChatgptClient } = createRequire(import.meta.url)('../core/chatgptResponsesAdapter')
describe('ChatGPT Responses adapter', () => {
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
})
