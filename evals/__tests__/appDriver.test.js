import { describe, it, expect } from 'vitest'
import { createRequire } from 'module'
import * as builders from '../../src/utils/chatSendPayload.mjs'
const require = createRequire(import.meta.url)
const { createTranscript } = require('../driver/transcript.cjs')
const { runScenario, EXCLUDED_TOOLS } = require('../driver/appDriver.cjs')

const scenario = (userTurns = ['hi']) => ({
  agents: [{ id: 'helper', name: 'Helper', description: '', prompt: 'You are a helpful assistant.' }],
  chat: { type: 'single', agentIds: ['helper'], mode: 'chat' },
  userTurns,
})
const chat = { id: 'chat-1', mode: 'chat', title: 'eval' }
const reply = text => [
  { type: 'agent_start', agentId: 'helper' },
  { type: 'text', text, agentId: 'helper' },
  { type: 'agent_end', agentId: 'helper' },
  { type: 'send_message_complete' },
]

// Scripted IPC: every send emits the next script step asynchronously, like the real handler.
function fakeInvoke(...scripts) {
  const calls = []
  const invoke = async (channel, payload, onSend, ...rest) => {
    calls.push({ channel, payload, rest })
    if (channel === 'agent:send-message') {
      const chunks = scripts.shift() || []
      setTimeout(() => chunks.forEach(chunk => onSend('agent:chunk', { chatId: payload.chatId ?? 'chat-1', chunk })), 1)
    }
    return { success: true }
  }
  return { invoke, calls }
}
const run = (invoke, extra = {}) => runScenario({ invoke, builders, scenario: scenario(), chat, timeoutMs: 2000, ...extra })

describe('runScenario', () => {
  it('completes one turn', async () => {
    const result = await run(fakeInvoke(reply('NW-1')).invoke)
    expect(result).toMatchObject({ outcome: 'completed', response: 'NW-1', turns: [{ user: 'hi', response: 'NW-1' }] })
    expect(result.messages).toHaveLength(2)
  })

  it('sends the payload the renderer sends for a single chat', async () => {
    const { invoke, calls } = fakeInvoke(reply('a'))
    await run(invoke)
    expect(calls[0].payload).toMatchObject({
      chatId: 'chat-1', groupIds: ['helper'], isGroup: false, text: 'hi', stickyTargetIds: [], enabledSkills: [], pendingAttachments: [],
      targetChatMeta: { systemAgentId: 'helper', mode: 'chat', permissionMode: 'inherit', chatTitle: 'eval' },
    })
  })

  it('sends the first exchange as history on the second turn', async () => {
    const { invoke, calls } = fakeInvoke(reply('a'), reply('b'))
    const result = await run(invoke, { scenario: scenario(['one', 'two']) })
    expect(calls[1].payload.messages).toHaveLength(3)
    expect(result.response).toBe('b')
  })

  it('times out without completion and stops the agent', async () => {
    const { invoke, calls } = fakeInvoke([])
    const result = await run(invoke, { timeoutMs: 20 })
    expect(result.outcome).toBe('timeout')
    expect(calls.map(call => call.channel)).toContain('agent:stop')
  })

  it('reports send errors', async () => {
    const result = await run(fakeInvoke([{ type: 'send_message_error', error: 'boom' }]).invoke)
    expect(result).toMatchObject({ outcome: 'error', error: 'boom' })
  })

  it('reports an agent error even when the send completes', async () => {
    const chunks = [{ type: 'agent_start', agentId: 'helper' }, { type: 'agent_error', agentId: 'helper', error: '401' }, { type: 'agent_end', agentId: 'helper' }, { type: 'send_message_complete' }]
    await expect(run(fakeInvoke(chunks).invoke)).resolves.toMatchObject({ outcome: 'error', error: '401' })
  })

  it('rejects permission requests and lets the run finish', async () => {
    const { invoke, calls } = fakeInvoke([{ type: 'permission_request', blockId: 'b1', toolName: 'file_operation', agentId: 'helper' }, ...reply('not allowed')])
    const result = await run(invoke)
    expect(result).toMatchObject({ outcome: 'completed', response: 'not allowed' })
    expect(result.events).toContainEqual({ turn: 0, type: 'permission_request', agentId: 'helper', name: 'file_operation' })
    const answer = calls.find(call => call.channel === 'agent:permission-response')
    expect(answer.payload).toBe('chat-1')
    expect(answer.rest[0]).toMatchObject({ blockId: 'b1', decision: 'reject' })
    expect(calls.map(call => call.channel)).not.toContain('agent:stop')
  })

  it('uses the external adapter reject option when a permission is requested', async () => {
    const { invoke, calls } = fakeInvoke([{ type: 'permission_request', blockId: 'b1', toolName: 'tool', agentId: 'helper', options: [{ optionId: 'deny-once', kind: 'reject_once' }] }, ...reply('denied')])
    await run(invoke)
    expect(calls.find(call => call.channel === 'agent:permission-response').rest[0]).toMatchObject({ blockId: 'b1', decision: 'deny-once' })
  })

  it('records calls to excluded tools as violations', async () => {
    const chunks = [{ type: 'agent_start', agentId: 'helper' }, { type: 'tool_call', name: EXCLUDED_TOOLS[0], toolCallId: 't1', agentId: 'helper' }, ...reply('x').slice(1)]
    const result = await run(fakeInvoke(chunks).invoke)
    expect(result.violations).toEqual([EXCLUDED_TOOLS[0]])
  })

  it('rejects a chat type that does not match its agents', async () => {
    await expect(run(fakeInvoke().invoke, { scenario: { ...scenario(), chat: { type: 'group', agentIds: ['a'] } } })).rejects.toThrow('does not match')
  })
})

describe('createTranscript', () => {
  it('drops an empty placeholder', () => {
    const transcript = createTranscript([])
    transcript.apply({ type: 'agent_start', agentId: 'a' })
    transcript.apply({ type: 'agent_end', agentId: 'a' })
    expect(transcript.messages).toEqual([])
  })

  it('keeps tool segments with their output and ignores sub-agent chunks', () => {
    const transcript = createTranscript([])
    transcript.apply({ type: 'agent_start', agentId: 'a' })
    transcript.apply({ type: 'text', text: 'leak', agentId: 'a', subagentId: 's' })
    transcript.apply({ type: 'tool_call', name: 'file_operation', toolCallId: 't1', input: { path: 'p' }, agentId: 'a' })
    transcript.apply({ type: 'tool_result', name: 'file_operation', toolCallId: 't1', result: 'done', agentId: 'a' })
    transcript.apply({ type: 'agent_end', agentId: 'a' })
    expect(transcript.messages).toHaveLength(1)
    expect(transcript.messages[0]).toMatchObject({ role: 'assistant', content: '', agentId: 'a', streaming: false })
    expect(transcript.messages[0].segments).toEqual([{ type: 'tool', name: 'file_operation', input: { path: 'p' }, output: 'done', toolCallId: 't1' }])
  })
})
