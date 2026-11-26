import { describe, it, expect } from 'vitest'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const { OpenAIClient } = require('../core/OpenAIClient')
const { toOpenAIMessages } = require('../messageConverter')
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
})
