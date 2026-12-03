import { describe, it, expect } from 'vitest'
import { messageTokenUsage } from '../messageTokenUsage'

describe('message token usage', () => {
  it('preserves reported read and write values while keeping writes in new input', () => {
    expect(messageTokenUsage({ inputTokens: 10, outputTokens: 5, cacheReadInputTokens: 80, cacheCreationInputTokens: 10, cacheTotalAvailable: true })).toEqual({ input: 20, output: 5, cacheRead: 80, cacheWrite: 10, cacheComplete: true })
  })
  it('persists a reported round estimate and ignores unavailable values', () => {
    expect(messageTokenUsage({ inputTokens: 10, outputTokens: 5, roundCostUsd: 0.002 })).toMatchObject({ roundCostUsd: 0.002 })
    expect(messageTokenUsage({ inputTokens: 10, outputTokens: 5, roundCostUsd: null })).toHaveProperty('roundCostUsd', null)
    expect(messageTokenUsage({ inputTokens: 10, outputTokens: 5 })).not.toHaveProperty('roundCostUsd')
  })
  it('does not invent unavailable cache values', () => {
    expect(messageTokenUsage({ inputTokens: 10, outputTokens: 5, cacheReadInputTokens: 0, cacheReadAvailable: false, cacheCreationInputTokens: 0, cacheWriteAvailable: false })).toEqual({ input: 10, output: 5 })
  })
})
