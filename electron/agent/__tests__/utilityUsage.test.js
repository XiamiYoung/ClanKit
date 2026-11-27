// @vitest-environment node
import { describe, it, expect } from 'vitest'

const { utilityUsage } = require('../core/utilityUsage')

describe('utility call usage', () => {
  it('separates cached tokens from the prompt for OpenAI-style and Google replies', () => {
    expect(utilityUsage({ usage: { prompt_tokens: 100, completion_tokens: 7, prompt_tokens_details: { cached_tokens: 40 } } }))
      .toEqual({ inputTokens: 60, outputTokens: 7, cacheCreationTokens: 0, cacheReadTokens: 40 })
    expect(utilityUsage({ usageMetadata: { promptTokenCount: 50, candidatesTokenCount: 5 } }))
      .toEqual({ inputTokens: 50, outputTokens: 5, cacheCreationTokens: 0, cacheReadTokens: 0 })
  })

  it('takes Anthropic counts as reported', () => {
    expect(utilityUsage({ usage: { input_tokens: 9, output_tokens: 3, cache_read_input_tokens: 80, cache_creation_input_tokens: 4 } }))
      .toEqual({ inputTokens: 9, outputTokens: 3, cacheCreationTokens: 4, cacheReadTokens: 80 })
  })

  it('counts nothing when the reply has no usage', () => {
    expect(utilityUsage({}).inputTokens).toBe(0)
  })
})
