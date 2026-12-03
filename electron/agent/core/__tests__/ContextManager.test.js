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

describe('ContextManager — clearing old tool results', () => {
  // A 10,000 token window: 40,000 characters, warning from 35%, clearing from 50% down to 40%.
  const exchange = (id, size) => [
    { role: 'assistant', content: '', tool_calls: [{ id }] },
    { role: 'tool', tool_call_id: id, content: id.repeat(size) },
  ]
  const conversation = sizes => [{ role: 'user', content: 'go' }, ...sizes.flatMap((size, i) => exchange(String.fromCharCode(97 + i), size))]
  const results = messages => messages.filter(m => m.role === 'tool').map(m => m.content)
  const cleared = text => text.includes('[Old tool result cleared]')

  it('clears the oldest results first and only as many as needed', () => {
    const out = new ContextManager(null, 10000).pruneToolResults(conversation(Array(7).fill(3500)))
    expect(results(out).map(cleared)).toEqual([true, true, true, false, false, false, false])
    expect(JSON.stringify(out).length).toBeLessThan(16000)
  })

  it('keeps small results, which would free next to nothing', () => {
    const out = new ContextManager(null, 10000).pruneToolResults(conversation([200, ...Array(7).fill(3500)]))
    expect(results(out)[0]).toBe('a'.repeat(200))
    expect(cleared(results(out)[1])).toBe(true)
  })

  it('asks the model once to take notes before anything is cleared', () => {
    const cm = new ContextManager(null, 10000)
    const first = cm.pruneToolResults(conversation(Array(4).fill(3700)))
    expect(results(first).some(cleared)).toBe(false)
    expect(results(first).at(-1)).toContain('will soon be removed')
    expect(results(first)[0]).not.toContain('will soon be removed')
    const second = cm.pruneToolResults([...first, ...exchange('e', 100)])
    expect(JSON.stringify(second).match(/will soon be removed/g)).toHaveLength(1)
  })

  it('puts the note into an Anthropic tool result', () => {
    const messages = [{ role: 'user', content: 'go' }, ...['a', 'b', 'c', 'd'].flatMap(id => [
      { role: 'assistant', content: [{ type: 'tool_use', id }] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: id.repeat(3700) }] },
    ])]
    const out = new ContextManager(null, 10000).pruneToolResults(messages)
    expect(out.at(-1).content[0].content).toContain('will soon be removed')
  })

  it('leaves old results whole while there is room for them', () => {
    const messages = conversation(Array(5).fill(9000))
    expect(new ContextManager(null, 100000).pruneToolResults(messages)).toEqual(messages)
  })

  it('shortens old large results once room runs short', () => {
    const out = new ContextManager(null, 20000).pruneToolResults(conversation(Array(5).fill(9000)))
    expect(results(out)[0]).toContain('[Tool result trimmed')
    expect(results(out).at(-1).startsWith('e'.repeat(9000))).toBe(true)
  })

  it('says nothing while there is plenty of room or the window is unknown', () => {
    for (const cm of [new ContextManager(null, 100000), new ContextManager(null, null)]) {
      expect(JSON.stringify(cm.pruneToolResults(conversation(Array(4).fill(3700))))).not.toContain('will soon be removed')
    }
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
    expect(cm.pruneToolResults(openai)[2].content.startsWith(result)).toBe(true)
    const anthropic = [
      { role: 'user', content: 'read it' },
      { role: 'assistant', content: [{ type: 'tool_use', id: 'a' }] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'a', content: result }] },
    ]
    expect(new ContextManager(null, 1000).pruneToolResults(anthropic)[2].content[0].content.startsWith(result)).toBe(true)
    const later = [...openai, { role: 'assistant', content: 'one' }, { role: 'assistant', content: 'two' }, { role: 'assistant', content: 'three' }]
    const cleared = cm.pruneToolResults(later)[2].content
    expect(cleared).toContain('[Old tool result cleared]')
    expect(cleared).toContain('call the tool again')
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

  it('splits OpenAI cached tokens without double counting and marks absent data unknown', () => {
    const cm = new ContextManager(null, 100000)
    cm.updateOpenAiUsage({ prompt_tokens: 100, completion_tokens: 5, prompt_tokens_details: { cached_tokens: 80 } })
    expect(cm.getMetrics()).toMatchObject({ inputTokens: 20, cacheReadInputTokens: 80, cacheReadAvailable: true, cacheTotalAvailable: true, effectiveInputTokens: 100 })
    cm.updateOpenAiUsage({ prompt_tokens: 12000, completion_tokens: 5, prompt_tokens_details: { cached_tokens: 4000, cache_write_tokens: 7000 } })
    expect(cm.getMetrics()).toMatchObject({ inputTokens: 1000, cacheReadInputTokens: 4000, cacheCreationInputTokens: 7000, cacheWriteAvailable: true, effectiveInputTokens: 12000 })
    cm.updateOpenAiUsage({ prompt_tokens: 50, completion_tokens: 2 })
    expect(cm.getMetrics()).toMatchObject({ inputTokens: 50, cacheReadAvailable: false, effectiveInputTokens: 50 })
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
