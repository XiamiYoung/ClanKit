import { describe, it, expect, vi } from 'vitest'
import { createRequire } from 'module'
const require = createRequire(import.meta.url)
const { buildReplyBanks, replyExampleCounts } = require('../driver/replyBankFixture.cjs')
const { _extractPairs } = require('../../electron/memory/ReplyBank')

describe('reply bank fixture', () => {
  it('passes distinct, chronological conversation pairs to the real extraction format', async () => {
    const definitions = [{ agentId: 'mira', agentName: 'Mira', pairs: Array.from({ length: 20 }, (_, i) => ({ trigger: `Hello ${i}`, reply: `Good morning ${i}` })) }]
    const build = vi.fn(async (id, messages) => ({ success: true, pairCount: _extractPairs(messages).length }))
    await buildReplyBanks({ definitions, replyBank: { build } })
    expect(build).toHaveBeenCalledOnce()
    const pairs = _extractPairs(build.mock.calls[0][1])
    expect(pairs).toHaveLength(20)
    expect(pairs[19]).toMatchObject({ triggerText: 'Hello 19', replyText: 'Good morning 19' })
  })

  it('fails the fixture instead of silently grading a missing or partial bank', async () => {
    const definitions = [{ agentId: 'mira', pairs: [{ trigger: 'Hi', reply: 'Hello' }] }]
    await expect(buildReplyBanks({ definitions, replyBank: { build: async () => ({ success: false, error: 'embedding model not downloaded' }) } })).rejects.toThrow(/embedding model/)
    await expect(buildReplyBanks({ definitions, replyBank: { build: async () => ({ success: true, pairCount: 0 }) } })).rejects.toThrow(/expected 1 pairs/)
  })

  it('counts examples from actual system messages across request formats', () => {
    const block = '## REAL REPLY EXAMPLES\nExample 1: similarity 0.9\nExample 2:\nEnd of examples.'
    expect(replyExampleCounts([
      { input: { messages: [{ role: 'system', content: block }] } },
      { input: { system: [{ type: 'text', text: block }] } },
      { input: { messages: [{ role: 'user', content: block }] } },
      { input: { messages: [{ role: 'system', content: 'No examples' }] } },
    ])).toEqual([2, 2])
  })
})
