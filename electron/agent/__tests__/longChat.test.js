// @vitest-environment node
import { describe, it, expect, vi } from 'vitest'

const { estimateTokens } = require('../core/tokenEstimate')
const { resolveBudget } = require('../core/BudgetResolver')
const { ContextManager, supportsNativeCompaction } = require('../core/ContextManager')
const { ensureSummary } = require('../core/Summarizer')
const { buildExtractionInput } = require('../core/memoryWindow')
const { mergeRunningSummary } = require('../../chat/ChatStore')

describe('token estimate', () => {
  it('counts about one token per CJK character and a quarter per other character', () => {
    expect(estimateTokens('a'.repeat(400))).toBe(100)
    expect(estimateTokens('中'.repeat(400))).toBe(400)
    expect(estimateTokens('ひらがなカタカナ한글，。')).toBe(12)
    expect(estimateTokens('中文' + 'a'.repeat(8))).toBe(4)
  })
})

describe('budget ceilings', () => {
  it('stops history from growing with a very large window', () => {
    const budget = resolveBudget({ modelId: 'm', providerType: 'openrouter', modelContextWindow: 1000000 })
    expect(budget.verbatimBudget).toBe(120000)
    expect(budget.summaryReserve).toBe(16000)
    expect(budget.retrievalReserve).toBe(20000)
  })

  it('keeps the window shares for ordinary windows', () => {
    const budget = resolveBudget({ modelId: 'm', providerType: 'openrouter', modelContextWindow: 64000 })
    expect(budget.verbatimBudget).toBe(32000)
    expect(budget.retrievalReserve).toBe(9600)
  })

  it('compacts a very large window well before it is full', () => {
    expect(new ContextManager('m', 1000000).compactTrigger).toBe(200000)
    expect(new ContextManager('m', 100000).compactTrigger).toBe(70000)
  })
})

describe('native compaction support', () => {
  it.each([
    ['claude-opus-4-6', true], ['claude-sonnet-4-6', true], ['claude-opus-5-5', true], ['claude-sonnet-5', true],
    ['claude-fable-5-2', true], ['anthropic/claude-opus-4.7', true],
    ['claude-haiku-4-5', false], ['claude-haiku-5-5', false], ['claude-sonnet-4-5', false],
    ['claude-opus-4-20250514', false], ['gpt-5', false], [undefined, false],
  ])('%s -> %s', (model, expected) => expect(supportsNativeCompaction(model)).toBe(expected))

  it('never splits a tool call from its result when trimming locally', () => {
    const turn = i => [
      { role: 'user', content: `ask ${i}` },
      { role: 'assistant', content: [{ type: 'tool_use', id: `t${i}`, name: 'x', input: {} }] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: `t${i}`, content: 'r' }] },
      { role: 'assistant', content: 'done' },
    ]
    const manager = new ContextManager('m', 1000)
    for (const turns of [[1, 2, 3], [1, 2, 3, 4], [1, 2, 3, 4, 5]]) {
      const out = manager.localTrim(turns.flatMap(turn), Infinity)
      expect(out[2].content).toMatch(/^ask /)
    }
  })
})

describe('running summary', () => {
  const turns = n => Array.from({ length: n }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: `m${i}` }))
  const store = () => {
    let map = null
    return {
      getRunningSummary: () => map?.a || null,
      saveRunningSummary: (_c, key, entry) => { map = mergeRunningSummary(map, key, entry) },
    }
  }
  const summarize = (chatStore, evicted, caller) => ensureSummary({ chatId: 'c', agentKey: 'a', evicted, chatStore, utilityModelCaller: caller })

  it('folds in only the new turns while the history is unchanged', async () => {
    const chatStore = store()
    const caller = vi.fn().mockResolvedValue('S')
    await summarize(chatStore, turns(4), caller)
    await summarize(chatStore, turns(6), caller)
    expect(caller.mock.calls[1][0].prompt).toContain('Existing summary')
    expect(caller.mock.calls[1][0].prompt).not.toContain('m3')
    expect(caller.mock.calls[1][0].prompt).toContain('m5')
  })

  it('starts over when a summarized turn was edited or removed', async () => {
    for (const changed of [turns(6).map((m, i) => (i === 3 ? { ...m, content: 'edited' } : m)), turns(6).filter((_, i) => i !== 1), turns(2)]) {
      const chatStore = store()
      const caller = vi.fn().mockResolvedValue('S')
      await summarize(chatStore, turns(4), caller)
      await summarize(chatStore, changed, caller)
      expect(caller.mock.calls[1][0].prompt).not.toContain('Existing summary')
      expect(caller.mock.calls[1][0].prompt).toContain(changed[0].content)
    }
  })

  it('does not offer a stale summary when the new one cannot be made', async () => {
    const chatStore = store()
    await summarize(chatStore, turns(4), async () => 'S')
    const out = await summarize(chatStore, turns(2), async () => '')
    expect(out.summaryBlock).toBe('')
    expect(out.unsummarized).toHaveLength(2)
  })
})

describe('memory extraction input', () => {
  const msg = (role, content) => ({ role, content })

  it('covers every exchange since the last extraction, this reply included', () => {
    const transcript = [msg('user', 'old'), msg('assistant', 'old reply'), msg('user', 'I like tea'), msg('assistant', 'noted'), msg('user', 'and cats'), msg('assistant', 'newest reply')]
    const input = buildExtractionInput(transcript, 2)
    expect(input.user).toBe('I like tea\n\nand cats')
    expect(input.assistant).toBe('noted\n\nnewest reply')
  })

  it('skips replayed skill text and keeps the most recent part when long', () => {
    const input = buildExtractionInput([msg('user', '[SKILL: x]\nbody'), msg('assistant', 'Skills loaded. I will follow these instructions.'), msg('user', 'a'.repeat(9000) + 'END'), msg('assistant', 'ok')], 0)
    expect(input.user).not.toContain('body')
    expect(input.assistant).toBe('ok')
    expect(input.user.length).toBeLessThanOrEqual(6000)
    expect(input.user.endsWith('END')).toBe(true)
  })

  it('starts over when the history got shorter, within a limit', () => {
    const transcript = Array.from({ length: 60 }, (_, i) => msg(i % 2 ? 'assistant' : 'user', `m${i};`))
    expect(buildExtractionInput(transcript, 80).user).toContain('m58;')
    expect(buildExtractionInput(transcript, 0).user).not.toContain('m0;')
  })
})
