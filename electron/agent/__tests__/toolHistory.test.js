// @vitest-environment node
// Earlier tool calls reach the model as provider tool records or as an app note, never as its own words.
import { describe, it, expect } from 'vitest'
import os from 'os'
import path from 'path'

const { expandToolHistory, hasToolRecord } = require('../toolHistory')
const { AgentLoop } = require('../agentLoop')

const call = (name, output, extra = {}) => ({ name, input: { path: 'a.txt' }, output, ok: true, ...extra })
const history = [
  { role: 'user', content: 'read a.txt' },
  { role: 'assistant', content: 'done', toolCalls: [call('file_operation', 'FILE-BODY'), call('file_operation', 'Error: no', { ok: false })] },
  { role: 'user', content: 'and again' },
]

describe('expandToolHistory', () => {
  it('turns earlier calls into paired tool blocks followed by the reply', () => {
    const out = expandToolHistory(history, { native: true })
    expect(out.map(m => m.role)).toEqual(['user', 'assistant', 'user', 'assistant', 'user'])
    const [first, second] = out[1].content
    expect(first).toMatchObject({ type: 'tool_use', name: 'file_operation', input: { path: 'a.txt' } })
    expect(first.id).not.toBe(second.id)
    expect(out[2].content).toEqual([
      { type: 'tool_result', tool_use_id: first.id, content: 'FILE-BODY' },
      { type: 'tool_result', tool_use_id: second.id, content: 'Error: no', is_error: true },
    ])
    expect(out[3]).toEqual({ role: 'assistant', content: 'done' })
  })

  it('always closes a tool-only reply, so the next user message does not continue the tool turn', () => {
    const out = expandToolHistory([{ role: 'assistant', content: '', toolCalls: [call('t', '')] }, { role: 'user', content: 'q' }], { native: true })
    expect(out.map(m => m.role)).toEqual(['assistant', 'user', 'assistant', 'user'])
    expect(out[1].content[0].content).toBeTruthy()
    expect(out[2].content).toBeTruthy()
  })

  it('makes tool names acceptable to the provider and keeps inputs as objects', () => {
    const out = expandToolHistory([{ role: 'assistant', content: 'x', toolCalls: [{ name: 'mcp.server/tool', input: 'raw text', output: 'o', ok: true }] }], { native: true })
    expect(out[0].content[0].name).toBe('mcp_server_tool')
    expect(out[0].content[0].input).toEqual({ input: 'raw text' })
  })

  it('otherwise puts an app record before the next user message and leaves the reply alone', () => {
    const out = expandToolHistory(history, { native: false })
    expect(out.map(m => m.role)).toEqual(['user', 'assistant', 'user'])
    expect(out[1]).toEqual({ role: 'assistant', content: 'done' })
    expect(out[2].content).toContain('FILE-BODY')
    expect(out[2].content.endsWith('and again')).toBe(true)
    expect(hasToolRecord(out[2].content)).toBe(true)
  })

  it('keeps multimodal user content and drops a record-only reply from the assistant side', () => {
    const out = expandToolHistory([
      { role: 'assistant', content: '', toolCalls: [call('t', 'R')] },
      { role: 'user', content: [{ type: 'text', text: 'q' }] },
    ], { native: false })
    expect(out.map(m => m.role)).toEqual(['assistant', 'user'])
    expect(out[0].content).toBeTruthy()
    expect(out[1].content.map(b => b.type)).toEqual(['text', 'text'])
    expect(out[1].content[0].text).toContain('R')
  })

  it('returns messages without tool calls unchanged and never forwards the field', () => {
    const plain = [{ role: 'user', content: 'q' }, { role: 'assistant', content: 'a' }]
    expect(expandToolHistory(plain, { native: true })).toEqual(plain)
    expect(JSON.stringify(expandToolHistory(history, { native: true }))).not.toContain('toolCalls')
    expect(JSON.stringify(expandToolHistory(history, { native: false }))).not.toContain('toolCalls')
  })

  it('recognises a tool record written as text', () => {
    expect(hasToolRecord('done\n\n[Tool execution log from this response:\n1. ✓ t({}) → ok\n]')).toBe(true)
    expect(hasToolRecord('I read the execution log you attached.')).toBe(false)
  })
})

const base = { customModel: 'm', modelContextWindow: 100000, dataPath: os.tmpdir(), DoCPath: path.join(os.tmpdir(), 'aidoc-tool-history-test') }
const fabricated = 'done\n\n[Tool execution log from this response:\n1. ✓ file_operation({"operation":"append"}) → Appended\n]'

/** An OpenAI-compatible loop that answers with the given replies in order. */
async function runOpenAi(type, messages, replies) {
  const loop = new AgentLoop({ ...base, provider: { type, apiKey: 'k', baseURL: 'http://localhost:1', model: 'm' } })
  const requests = []
  loop.anthropicClient.getClient = () => ({ chat: { completions: { create: async params => {
    requests.push(JSON.parse(JSON.stringify(params.messages)))
    const content = replies[Math.min(requests.length, replies.length) - 1]
    return (async function* () { yield { choices: [{ delta: { content }, finish_reason: 'stop' }] } })()
  } } } })
  await loop.run(messages, [], [], () => {})
  return requests
}

async function runAnthropic(messages, replies) {
  const loop = new AgentLoop({ ...base, provider: { type: 'anthropic', apiKey: 'k', baseURL: 'http://localhost:1', model: 'claude-test' } })
  const requests = []
  loop.anthropicClient.getClient = () => ({ messages: { stream(params) {
    requests.push(JSON.parse(JSON.stringify(params.messages)))
    const text = replies[Math.min(requests.length, replies.length) - 1]
    return {
      async *[Symbol.asyncIterator]() {
        yield { type: 'content_block_start', content_block: { type: 'text', text: '' } }
        yield { type: 'content_block_delta', delta: { type: 'text_delta', text } }
        yield { type: 'content_block_stop' }
        yield { type: 'message_delta', delta: { stop_reason: 'end_turn' } }
      },
      async finalMessage() { return { content: [{ type: 'text', text }], usage: { input_tokens: 1, output_tokens: 1 } } },
    }
  } } })
  await loop.run(messages, [], [], () => {})
  return requests
}

describe('tool history in the agent loop', () => {
  it('sends native tool calls to the official OpenAI API', async () => {
    const [request] = await runOpenAi('openai_official', history, ['ok'])
    const calling = request.find(m => m.tool_calls)
    expect(calling.tool_calls).toHaveLength(2)
    expect(request.filter(m => m.role === 'tool').map(m => m.tool_call_id)).toEqual(calling.tool_calls.map(c => c.id))
    expect(JSON.stringify(request)).not.toContain('toolCalls')
  })

  it('sends an app record to other compatible providers', async () => {
    const [request] = await runOpenAi('custom', history, ['ok'])
    expect(request.some(m => m.tool_calls || m.role === 'tool')).toBe(false)
    expect(request.at(-1).role).toBe('user')
    expect(request.at(-1).content).toContain('FILE-BODY')
    expect(request.find(m => m.role === 'assistant').content).toBe('done')
  })

  it('sends native tool blocks to Anthropic', async () => {
    const [request] = await runAnthropic(history, ['ok'])
    const text = JSON.stringify(request)
    expect(text).toContain('"type":"tool_use"')
    expect(text).toContain('"type":"tool_result"')
    expect(text).not.toContain('toolCalls')
  })

  it.each([
    ['OpenAI-compatible', replies => runOpenAi('custom', [{ role: 'user', content: 'append' }], replies)],
    ['Anthropic', replies => runAnthropic([{ role: 'user', content: 'append' }], replies)],
  ])('asks once for real calls when a %s reply only writes a tool record', async (name, run) => {
    const requests = await run([fabricated, 'I did not run it.'])
    expect(requests).toHaveLength(2)
    const last = requests[1].at(-1)
    expect(last.role).toBe('user')
    expect(JSON.stringify(last.content)).toContain('no tool was called')
    // A second fabricated record ends the run instead of looping.
    expect(await run([fabricated, fabricated])).toHaveLength(2)
  })
})
