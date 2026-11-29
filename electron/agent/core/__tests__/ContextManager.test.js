import { describe, it, expect, vi } from 'vitest'

vi.mock('../../../logger', () => ({
  logger: {
    agent: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}))

import { ContextManager } from '../ContextManager.js'

describe('ContextManager — unknown window handling', () => {
  it('trims each large Anthropic tool result independently', () => {
    const cm = new ContextManager(null, null)
    const messages = [
      { role: 'user', content: [
        { type: 'tool_result', tool_use_id: 'a', content: 'short' },
        { type: 'tool_result', tool_use_id: 'b', content: 'b'.repeat(5000) },
        { type: 'tool_result', tool_use_id: 'c', content: 'c'.repeat(5000) },
      ] },
      ...Array.from({ length: 3 }, () => ({ role: 'assistant', content: 'ok' })),
    ]
    const results = cm.pruneToolResults(messages)[0].content
    expect(results[0].content).toBe('short')
    expect(results[1].content).toContain('b'.repeat(1500))
    expect(results[2].content).toContain('c'.repeat(1500))
    expect(results[1].content.length).toBeLessThan(5000)
    expect(results[2].content.length).toBeLessThan(5000)
  })
  it('never auto-compacts when the window is unknown', () => {
    const cm = new ContextManager(null, null)
    cm.inputTokens = 500_000  // huge number
    expect(cm.shouldCompact()).toBe(false)
    expect(cm.isExhausted()).toBe(false)
  })

  it('getMetrics reports 0 maxTokens / 0 percentage when unknown', () => {
    const cm = new ContextManager(null, null)
    cm.inputTokens = 50_000
    const m = cm.getMetrics()
    expect(m.maxTokens).toBe(0)
    expect(m.percentage).toBe(0)
    expect(m.inputTokens).toBe(50_000)
  })

  it('localTrim becomes a no-op without forced estimatedTokens when window is unknown', () => {
    const cm = new ContextManager(null, null)
    const msgs = Array.from({ length: 20 }, (_, i) => ({ role: i % 2 ? 'user' : 'assistant', content: `msg${i}` }))
    const trimmed = cm.localTrim(msgs, 0)
    expect(trimmed.length).toBeLessThanOrEqual(msgs.length + 2)
  })

  it('pruneToolResults stage 2 (hard clear) never triggers when window is unknown', () => {
    const cm = new ContextManager(null, null)
    const bigToolResult = 'x'.repeat(50_000)
    const msgs = [
      { role: 'user', content: [{ type: 'tool_result', content: bigToolResult }] },
      { role: 'assistant', content: 'ok' },
      { role: 'assistant', content: 'ok' },
      { role: 'assistant', content: 'ok' },
    ]
    const pruned = cm.pruneToolResults(msgs)
    const hasHardClearMarker = JSON.stringify(pruned).includes('[Old tool result cleared]')
    expect(hasHardClearMarker).toBe(false)
  })
})

describe('ContextManager — known window handling', () => {
  it('keeps the newest tool results while there are fewer than three replies', () => {
    const cm = new ContextManager(null, 1000)
    const result = 'r'.repeat(5000) // far over half of the window
    const openai = [
      { role: 'user', content: 'read it' },
      { role: 'assistant', content: '', tool_calls: [{ id: 'a' }] },
      { role: 'tool', tool_call_id: 'a', content: result },
    ]
    expect(cm.pruneToolResults(openai)[2].content).toBe(result)
    const anthropic = [
      { role: 'user', content: 'read it' },
      { role: 'assistant', content: [{ type: 'tool_use', id: 'a' }] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'a', content: result }] },
    ]
    expect(cm.pruneToolResults(anthropic)[2].content[0].content).toBe(result)
    const later = [...openai, { role: 'assistant', content: 'one' }, { role: 'assistant', content: 'two' }, { role: 'assistant', content: 'three' }]
    expect(cm.pruneToolResults(later)[2].content).toBe('[Old tool result cleared]')
  })

  it('keeps the assistant tool call when trimming before its result', () => {
    const cm = new ContextManager(null, 100)
    const messages = [
      { role: 'user', content: 'first' },
      { role: 'assistant', content: '', tool_calls: [{ id: 'call-a' }] },
      { role: 'tool', tool_call_id: 'call-a', content: 'result' },
      { role: 'assistant', content: 'done' },
      { role: 'user', content: 'next' },
      { role: 'assistant', content: 'answer' },
    ]
    const trimmed = cm.localTrim(messages, 100)
    expect(trimmed.find(m => m.tool_call_id === 'call-a')).toBeDefined()
    expect(trimmed.find(m => m.tool_calls?.some(call => call.id === 'call-a'))).toBeDefined()
  })
  it('computes thresholds from the supplied window', () => {
    const cm = new ContextManager(null, 100_000)
    expect(cm.compactTrigger).toBe(70_000)
    expect(cm.localTrimTarget).toBe(40_000)
    expect(cm.hasKnownContext).toBe(true)
  })

  it('shouldCompact fires above the 70% trigger', () => {
    const cm = new ContextManager(null, 100_000)
    cm.inputTokens = 60_000
    expect(cm.shouldCompact()).toBe(false)
    cm.inputTokens = 75_000
    expect(cm.shouldCompact()).toBe(true)
  })

  it('isExhausted fires above 90% of the window', () => {
    const cm = new ContextManager(null, 100_000)
    cm.inputTokens = 89_999
    expect(cm.isExhausted()).toBe(false)
    cm.inputTokens = 91_000
    expect(cm.isExhausted()).toBe(true)
  })

  it('getMetrics reports real percentage when known', () => {
    const cm = new ContextManager(null, 100_000)
    cm.inputTokens = 45_000
    cm.outputTokens = 1_000
    const m = cm.getMetrics()
    expect(m.maxTokens).toBe(100_000)
    expect(m.percentage).toBe(45)
  })
})

describe('ContextManager — prompt caching (effectiveInputTokens)', () => {
  // With Anthropic prompt caching, response.usage.input_tokens is only the *non-cached*
  // delta. The full payload the model sees is input + cache_creation + cache_read.
  // shouldCompact/isExhausted/percentage must all use that sum, not raw inputTokens,
  // or compact will never trigger in long cached conversations.

  it('effectiveInputTokens sums the three cache-related fields', () => {
    const cm = new ContextManager(null, 1_000_000)
    cm.inputTokens = 3_210
    cm.cacheCreationInputTokens = 3_161
    cm.cacheReadInputTokens = 70_020
    expect(cm.effectiveInputTokens).toBe(76_391)
  })

  it('getMetrics percentage uses effectiveInputTokens, not raw inputTokens', () => {
    const cm = new ContextManager(null, 1_000_000)
    // Mirrors the bug report: caching makes inputTokens tiny but real occupancy is ~76k
    cm.inputTokens = 3_210
    cm.cacheCreationInputTokens = 3_161
    cm.cacheReadInputTokens = 70_020
    const m = cm.getMetrics()
    expect(m.effectiveInputTokens).toBe(76_391)
    expect(m.percentage).toBe(8)   // round(76391 / 1_000_000 * 100) — not 0
  })

  it('updateUsage populates all three cache fields from response.usage', () => {
    const cm = new ContextManager(null, 1_000_000)
    cm.updateUsage({ usage: {
      input_tokens: 3_210,
      output_tokens: 92,
      cache_creation_input_tokens: 3_161,
      cache_read_input_tokens: 70_020,
    }})
    expect(cm.effectiveInputTokens).toBe(76_391)
  })

  it('shouldCompact fires on effective occupancy even when raw inputTokens is small', () => {
    const cm = new ContextManager(null, 100_000)  // trigger at 70_000
    cm.inputTokens = 5_000                         // raw alone wouldn't trigger
    cm.cacheReadInputTokens = 68_000               // but cached history pushes us over
    expect(cm.shouldCompact()).toBe(true)
  })

  it('isExhausted fires on effective occupancy even when raw inputTokens is small', () => {
    const cm = new ContextManager(null, 100_000)  // threshold at 90_000
    cm.inputTokens = 1_000
    cm.cacheReadInputTokens = 92_000
    expect(cm.isExhausted()).toBe(true)
  })

  it('backwards-compatible: behaves identically when cache fields are zero', () => {
    const cm = new ContextManager(null, 100_000)
    cm.inputTokens = 75_000
    // No cache fields set — effective == raw
    expect(cm.effectiveInputTokens).toBe(75_000)
    expect(cm.shouldCompact()).toBe(true)
    expect(cm.getMetrics().percentage).toBe(75)
  })
})
