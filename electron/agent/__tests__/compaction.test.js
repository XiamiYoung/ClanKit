// @vitest-environment node
import { describe, it, expect, vi } from 'vitest'
import { createRequire } from 'module'
const require = createRequire(import.meta.url)
const { sliceFromLastCompaction } = require('../messageConverter')
const { AgentLoop } = require('../agentLoop')
const { ContextManager } = require('../core/ContextManager')

// Compaction checkpoint = a contiguous block of compaction-tagged messages
// (user marker + assistant summary [+ system banner]) inserted by the renderer.
// sliceFromLastCompaction returns [checkpoint block ...everything after], so the
// model sees [summary + recent], not the full pre-checkpoint history.

const U = (c, extra = {}) => ({ role: 'user', content: c, ...extra })
const A = (c, extra = {}) => ({ role: 'assistant', content: c, ...extra })

describe('sliceFromLastCompaction', () => {
  it('returns messages unchanged when there is no checkpoint', () => {
    const msgs = [U('q1'), A('a1'), U('q2')]
    expect(sliceFromLastCompaction(msgs, 'agent-1')).toEqual(msgs)
  })

  it('slices from the last checkpoint, dropping pre-checkpoint history', () => {
    const msgs = [
      U('old1'), A('old2'), U('old3'), A('old4'),
      U('[Context compaction requested]', { compaction: true, _compactionAgentId: 'agent-1' }),
      A('SUMMARY of old1-4', { compaction: true, _compactionAgentId: 'agent-1' }),
      U('new question'), A('new answer'),
    ]
    const out = sliceFromLastCompaction(msgs, 'agent-1')
    expect(out).toEqual([
      U(expect.stringMatching(/summary/), { compaction: true, _compactionAgentId: 'agent-1' }),
      A('SUMMARY of old1-4', { compaction: true, _compactionAgentId: 'agent-1' }),
      U('new question'), A('new answer'),
    ])
  })

  it('uses the LAST checkpoint when multiple exist', () => {
    const msgs = [
      U('a'), A('b'),
      U('[Context compaction requested]', { compaction: true, _compactionAgentId: 'x' }),
      A('SUMMARY 1', { compaction: true, _compactionAgentId: 'x' }),
      U('mid'), A('mid2'),
      U('[Context compaction requested]', { compaction: true, _compactionAgentId: 'x' }),
      A('SUMMARY 2', { compaction: true, _compactionAgentId: 'x' }),
      U('latest'),
    ]
    const out = sliceFromLastCompaction(msgs, 'x')
    expect(out[0].content).toMatch(/summary/)
    expect(out[1].content).toBe('SUMMARY 2')
    expect(out[out.length - 1].content).toBe('latest')
    expect(out).toHaveLength(3)
  })

  it('ignores another agent\'s checkpoint', () => {
    const msgs = [
      U('a'), A('b'),
      U('[Context compaction requested]', { compaction: true, _compactionAgentId: 'other' }),
      A('OTHER SUMMARY', { compaction: true, _compactionAgentId: 'other' }),
      U('c'),
    ]
    // No checkpoint for 'mine' → unchanged
    expect(sliceFromLastCompaction(msgs, 'mine')).toEqual(msgs)
  })

  it('treats a null _compactionAgentId checkpoint as shared (matches any agent)', () => {
    const msgs = [
      U('a'), A('b'),
      U('[Context compaction requested]', { compaction: true, _compactionAgentId: null }),
      A('SHARED SUMMARY', { compaction: true, _compactionAgentId: null }),
      U('c'),
    ]
    const out = sliceFromLastCompaction(msgs, 'anyone')
    expect(out[1].content).toBe('SHARED SUMMARY')
    expect(out).toHaveLength(3)
  })

  it('keeps a contiguous checkpoint block including a system banner', () => {
    const msgs = [
      U('old'), A('old2'),
      U('[Context compaction requested]', { compaction: true, _compactionAgentId: 'x' }),
      A('SUMMARY', { compaction: true, _compactionAgentId: 'x' }),
      { role: 'system', content: 'Context compacted', compaction: true, _compactionAgentId: 'x' },
      U('next'),
    ]
    const out = sliceFromLastCompaction(msgs, 'x')
    expect(out[0].content).toMatch(/summary/)
    expect(out.length).toBe(4) // marker + summary + banner + next
  })

  it('ignores a legacy placeholder or incomplete checkpoint', () => {
    const tag = { compaction: true, _compactionAgentId: 'x' }
    const msgs = [
      U('old'), A('old answer'),
      U('[Context compaction requested]', tag), A('[Context compacted]', tag),
      U('[Context compaction requested]', tag),
      U('next'),
    ]
    expect(sliceFromLastCompaction(msgs, 'x')).toEqual(msgs)
  })

  it('ignores a later unsuccessful checkpoint when an earlier summary is usable', () => {
    const tag = { compaction: true, _compactionAgentId: 'x' }
    const msgs = [
      U('old'), A('old answer'),
      U('[Context compaction requested]', tag), A('First summary', tag),
      U('new fact'),
      U('[Context compaction requested]', tag), A('[Context compacted]', tag),
      U('next'),
    ]
    expect(sliceFromLastCompaction(msgs, 'x').slice(1)).toEqual(msgs.slice(3))
  })
})

describe('standalone manual compaction', () => {
  const history = [U('Case K-42 uses the old schema.'), A('Next step is to inspect the storage module.')]

  function makeLoop({ response, utilityModelCaller } = {}) {
    const create = vi.fn().mockResolvedValue(response)
    const createBeta = vi.fn().mockResolvedValue(response)
    const anthropicClient = {
      getClient: () => ({ messages: { create }, beta: { messages: { create: createBeta } } }),
      resolveModel: () => 'fixture-model',
    }
    const loop = {
      anthropicClient,
      config: { utilityModelCaller },
      contextManager: new ContextManager(anthropicClient, 200000),
      toolRegistry: { loadForAgents: vi.fn() },
      isOpenAI: Boolean(utilityModelCaller),
    }
    const onChunk = vi.fn()
    const compact = () => AgentLoop.prototype.compactStandalone.call(loop, history, [], [], onChunk)
    return { compact, create, createBeta, loop, onChunk }
  }

  it('asks Anthropic for a structured text summary on demand below the native threshold', async () => {
    const { compact, create, createBeta, onChunk } = makeLoop({
      response: {
        stop_reason: 'end_turn',
        content: [{ type: 'text', text: '  - K-42 uses the old schema. Inspect the storage module next.  ' }],
        usage: { input_tokens: 80, output_tokens: 20 },
      },
    })

    const result = await compact()

    expect(createBeta).not.toHaveBeenCalled()
    const request = create.mock.calls[0][0]
    expect(request.system).toMatch(/structured summary/i)
    expect(request.messages).toEqual([U('User: Case K-42 uses the old schema.\nAssistant: Next step is to inspect the storage module.')])
    expect(request).not.toHaveProperty('context_management')
    expect(result.assistantContent).toBe('- K-42 uses the old schema. Inspect the storage module next.')
    expect(result.metrics.compactionCount).toBe(1)
    expect(onChunk).toHaveBeenCalledWith({ type: 'context_update', metrics: result.metrics })
  })

  it.each([
    { stop_reason: 'end_turn', content: [{ type: 'text', text: '  ' }] },
    { stop_reason: 'max_tokens', content: [{ type: 'text', text: 'Partial summary' }] },
    { stop_reason: 'refusal', content: [{ type: 'text', text: 'Refused' }] },
    { stop_reason: 'end_turn', content: [{ type: 'text', text: ' [Context compacted] ' }] },
    { stop_reason: 'end_turn', content: [{ type: 'compaction', content: 'Opaque native block' }] },
  ])('rejects an unusable Anthropic response with stop reason $stop_reason', async response => {
    const { compact, loop, onChunk } = makeLoop({ response })

    await expect(compact()).rejects.toThrow(/valid summary/)

    expect(loop.contextManager.compactionCount).toBe(0)
    expect(onChunk).not.toHaveBeenCalled()
  })

  it('rejects empty text from a non-Anthropic utility model', async () => {
    const utilityModelCaller = vi.fn().mockResolvedValue('  ')
    const { compact, create, loop, onChunk } = makeLoop({ utilityModelCaller })

    await expect(compact()).rejects.toThrow(/valid summary/)

    expect(utilityModelCaller).toHaveBeenCalledOnce()
    expect(create).not.toHaveBeenCalled()
    expect(loop.contextManager.compactionCount).toBe(0)
    expect(onChunk).not.toHaveBeenCalled()
  })
})

describe('replaying a compaction', () => {
  it('tells the model the next message is the summary of the earlier chat', () => {
    const tag = { compaction: true, _compactionAgentId: 'x' }
    const stored = [U('old'), A('old answer'), U('[Context compaction requested]', tag), A('- Uses PostgreSQL', tag), U('next')]
    const out = sliceFromLastCompaction(stored, 'x')
    expect(out[0].content).toMatch(/earlier conversation .* summary/i)
    expect(out[1].content).toBe('- Uses PostgreSQL')
    expect(stored[2].content).toBe('[Context compaction requested]')
  })
})
