// @vitest-environment node
import { describe, it, expect, vi } from 'vitest'
import os from 'os'
import path from 'path'

const { AgentLoop } = require('../agentLoop')

const config = {
  customModel: 'm', modelContextWindow: 100000, steerable: true,
  dataPath: os.tmpdir(), DoCPath: path.join(os.tmpdir(), 'aidoc-steer'),
  provider: { type: 'openrouter', apiKey: 'k', baseURL: 'http://localhost:1', model: 'm' },
}

// The model calls one tool and then answers; `during` runs inside the given step.
function steerLoop({ during = {}, extra = {} } = {}) {
  const loop = new AgentLoop({ ...config, ...extra })
  const requests = []
  loop.anthropicClient.getClient = () => ({ chat: { completions: { create: async params => {
    requests.push(JSON.parse(JSON.stringify(params.messages)))
    const n = requests.length
    return (async function* () {
      during[n]?.(loop)
      if (n > 1) return yield { choices: [{ delta: { content: `answer-${n}` }, finish_reason: 'stop' }] }
      yield { choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', type: 'function', function: { name: 'file_operation', arguments: '{}' } }] }, finish_reason: 'tool_calls' }] }
    })()
  } } } })
  vi.spyOn(loop.toolRegistry, 'execute').mockImplementation(async () => {
    during.tool?.(loop)
    return { success: true, content: [{ type: 'text', text: 'record' }] }
  })
  const chunks = []
  const run = () => loop.run([{ role: 'user', content: 'Start.' }], [], [], c => chunks.push(c))
  return { loop, requests, chunks, run }
}

const applied = chunks => chunks.filter(c => c.type === 'steer_applied')

describe('reasoning from an OpenAI-compatible model', () => {
  it('is reported as thinking, apart from the reply', async () => {
    const loop = new AgentLoop(config)
    loop.anthropicClient.getClient = () => ({ chat: { completions: { create: async () => (async function* () {
      yield { choices: [{ delta: { reasoning_content: 'compare both' } }] }
      yield { choices: [{ delta: { content: 'the first' }, finish_reason: 'stop' }] }
    })() } } })
    const chunks = []
    await loop.run([{ role: 'user', content: 'Which?' }], [], [], c => chunks.push(c))
    expect(chunks.filter(c => c.type === 'thinking' || c.type === 'text')).toEqual([{ type: 'thinking', text: 'compare both' }, { type: 'text', text: 'the first' }])
  })
})

describe('adding a message to a running reply', () => {
  it('is read after the current tool call', async () => {
    let outcome
    const { requests, chunks, run } = steerLoop({ during: { tool: loop => { outcome = loop.steer('one file only', [], 'm1') } } })
    await run()

    expect(outcome).toEqual({ outcome: 'injected' })
    expect(chunks.some(c => c.type === 'steering_support' && c.supported)).toBe(true)
    const roles = requests[1].map(m => m.role)
    expect(roles.slice(-2)).toEqual(['tool', 'user'])
    expect(JSON.stringify(requests[1].at(-1))).toContain('one file only')
    expect(applied(chunks)).toEqual([expect.objectContaining({ messageIds: ['m1'], messages: [{ id: 'm1', text: 'one file only', attachments: [] }] })])
    expect(requests).toHaveLength(2)
  })

  it('gets another step when it arrives during the final answer', async () => {
    const { requests, chunks, run } = steerLoop({ during: { 2: loop => loop.steer('and test it', [], 'm2') } })
    await run()

    expect(requests).toHaveLength(3)
    expect(requests[2].slice(-2).map(m => m.role)).toEqual(['assistant', 'user'])
    expect(JSON.stringify(requests[2].at(-1))).toContain('and test it')
    const order = chunks.filter(c => c.type === 'text' || c.type === 'steer_applied').map(c => c.text || 'steered')
    expect(order).toEqual(['answer-2', 'steered', 'answer-3'])
  })

  it('carries attached files', async () => {
    const file = { type: 'text', name: 'notes.txt', path: 'notes.txt', content: 'secret-note' }
    const { requests, run } = steerLoop({ during: { tool: loop => loop.steer('use this', [file], 'm1') } })
    await run()
    expect(JSON.stringify(requests[1].at(-1))).toContain('secret-note')
  })

  it('is refused once the reply has ended', async () => {
    const { loop, run } = steerLoop()
    await run()
    expect(loop.steer('late', [], 'm3')).toEqual({ outcome: 'no_turn' })
  })

  it('is not offered to runs without a chat window', async () => {
    let outcome
    const { chunks, run } = steerLoop({ extra: { steerable: false }, during: { tool: loop => { outcome = loop.steer('x', [], 'm1') } } })
    await run()
    expect(outcome).toEqual({ outcome: 'no_turn' })
    expect(chunks.some(c => c.type === 'steering_support')).toBe(false)
  })
})
