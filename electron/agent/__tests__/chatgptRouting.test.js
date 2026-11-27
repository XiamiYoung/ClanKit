import { describe, it, expect } from 'vitest'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
const require = createRequire(import.meta.url)
const { OpenAIClient } = require('../core/OpenAIClient')
const { ContextManager } = require('../core/ContextManager')
const { toOpenAIMessages } = require('../messageConverter')
const { AgentLoop } = require('../agentLoop')

async function firstRequest(extra = {}) {
  const loop = new AgentLoop({
    provider: { type: 'openai_chatgpt', apiKey: 'chatgpt-oauth:p', baseURL: 'https://example.test/v1', model: 'model' },
    modelContextWindow: 100000,
    dataPath: os.tmpdir(),
    DoCPath: path.join(os.tmpdir(), 'aidoc-chatgpt-routing-test'),
    ...extra,
  })
  const calls = []
  loop.anthropicClient.getClient = () => ({ chat: { completions: { create: async params => {
    calls.push(params)
    return (async function* () { yield { choices: [{ delta: { content: 'done' }, finish_reason: 'stop' }] } })()
  } } } })
  await loop.run([{ role: 'user', content: 'go' }], [], [], () => {}, undefined, {}, [], [])
  return calls[0]
}
describe('ChatGPT routing', () => {
  it('selects the adapter by credential reference and omits token limits', () => {
    const client = new OpenAIClient({ openaiApiKey: 'chatgpt-oauth:p', openaiBaseURL: 'https://example.test/v1', customModel: 'model' })
    expect(client.isChatgptPlan).toBe(true)
    expect(client.tokenLimit(100)).toEqual({})
    expect(client.resolveModel()).toBe('model')
  })
  it('preserves opaque provider items in native assistant messages', () => {
    const items = [{ type: 'reasoning', encrypted_content: 'opaque' }]
    const result = toOpenAIMessages('', [{ role: 'assistant', content: '', provider_items: items }])
    expect(result.find(m => m.role === 'assistant').provider_items).toEqual(items)
  })

  it('keeps the complete tool turn when ChatGPT Plan trims older context', () => {
    const messages = [
      { role: 'user', content: 'Old question' },
      { role: 'assistant', content: 'Old answer' },
      { role: 'user', content: 'Use tools' },
      { role: 'assistant', tool_calls: [{ id: 'a' }] },
      { role: 'tool', tool_call_id: 'a', content: 'a result' },
      { role: 'assistant', tool_calls: [{ id: 'b' }] },
      { role: 'tool', tool_call_id: 'b', content: 'b result' },
    ]
    const manager = new ContextManager(null, 100)
    expect(manager.localTrim(messages, 90, true).slice(2)).toEqual(messages.slice(2))
    expect(manager.localTrim(messages, 90).slice(2)).toEqual(messages.slice(3))
  })

  it('enables hosted web search by default', async () => {
    expect((await firstRequest()).webSearch).toBe(true)
  })

  it('keeps hosted web search out of restricted tool runs', async () => {
    expect((await firstRequest({ excludedToolNames: ['web_search'] })).webSearch).toBeUndefined()
    expect((await firstRequest({ extraTools: {}, exclusiveTools: true })).webSearch).toBeUndefined()
  })
})
