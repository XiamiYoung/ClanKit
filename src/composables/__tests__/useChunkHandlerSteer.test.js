// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest'
import { reactive } from 'vue'

const chats = reactive({ chats: [], persist: vi.fn(), markCompleted: vi.fn(), activeChatId: 'c' })
vi.mock('../../stores/chats', () => ({ useChatsStore: () => chats }))
vi.mock('../../stores/agents', () => ({ useAgentsStore: () => ({ getAgentById: () => null }) }))
vi.mock('../../i18n/useI18n', () => ({ useI18n: () => ({ t: key => key }) }))

import { useChunkHandler } from '../useChunkHandler'

function setup() {
  chats.chats = [{ id: 'c', isRunning: true, userAgentId: 'u', groupAgentIds: [], messages: [{ id: 'u1', role: 'user', content: 'start' }] }]
  const followUps = {
    takeApplied: vi.fn(() => ({ matched: true, items: [{ id: 'm1', text: 'one file only', attachments: [], longBlobs: {} }] })),
    onAgentEnd: vi.fn(), onTurnEnd: vi.fn(),
  }
  const handler = useChunkHandler({ scrollToBottom: () => {}, dbg: () => {}, getFollowUps: () => followUps })
  const send = chunk => handler.handleChunk('c', { agentId: 'x', agentName: 'Cody', ...chunk })
  return { followUps, send, messages: () => chats.chats[0].messages }
}

describe('thoughts of a replying member', () => {
  it('are kept as their own part, outside the reply text', async () => {
    const { send, messages } = setup()
    await send({ type: 'agent_start' })
    await send({ type: 'thinking_start' })
    await send({ type: 'thinking', text: 'plan' })
    await send({ type: 'thinking', text: ' it' })
    await send({ type: 'thinking_start' })
    await send({ type: 'thinking', text: 'check it' })
    await send({ type: 'text', text: 'done' })
    await send({ type: 'agent_end' })
    const reply = messages().at(-1)
    expect(reply.segments).toEqual([{ type: 'thinking', content: 'plan it\n\ncheck it' }, { type: 'text', content: 'done' }])
    expect(reply.content).toBe('done')
  })

  it('alone do not leave a bubble behind', async () => {
    const { send, messages } = setup()
    await send({ type: 'agent_start' })
    await send({ type: 'thinking', text: 'hm' })
    await send({ type: 'agent_end' })
    expect(messages()).toHaveLength(1)
  })
})

describe('a message read by a replying member', () => {
  it('ends the bubble and continues below the message', async () => {
    const { send, messages, followUps } = setup()
    await send({ type: 'agent_start' })
    await send({ type: 'text', text: 'writing files' })
    await send({ type: 'tool_call', name: 'write', input: {}, toolCallId: 't1' })
    await send({ type: 'steer_applied', messageIds: ['m1'] })
    await send({ type: 'tool_result', name: 'write', result: 'cancelled', toolCallId: 't1' })
    await send({ type: 'text', text: 'one file now' })
    await send({ type: 'agent_end' })

    expect(messages().map(m => [m.role, m.content])).toEqual([
      ['user', 'start'], ['assistant', 'writing files'], ['user', 'one file only'], ['assistant', 'one file now'],
    ])
    const [, first, steered, second] = messages()
    expect(first.streaming).toBe(false)
    expect(first.segments.map(s => s.type)).toEqual(['text'])
    expect(steered).toMatchObject({ id: 'm1', steered: true, userAgentId: 'u' })
    expect(second.segments.map(s => s.type)).toEqual(['tool', 'text'])
    expect(second.segments[0].output).toBe('cancelled')
    expect(second.agentId).toBe('x')
    expect(first.timestamp).toBeLessThan(steered.timestamp)
    expect(followUps.onAgentEnd).toHaveBeenCalledWith('c', 'x')
  })

  it('moves a still empty bubble below the message', async () => {
    const { send, messages } = setup()
    await send({ type: 'agent_start' })
    await send({ type: 'steer_applied', messageIds: ['m1'] })
    await send({ type: 'text', text: 'done' })
    await send({ type: 'agent_end' })
    expect(messages().map(m => m.content)).toEqual(['start', 'one file only', 'done'])
  })

  it('reports the end of the turn', async () => {
    const { followUps } = setup()
    const handler = useChunkHandler({ scrollToBottom: () => {}, dbg: () => {}, getFollowUps: () => followUps })
    await handler.handleChunk('c', { type: 'send_message_complete' })
    expect(followUps.onTurnEnd).toHaveBeenCalledWith('c')
  })
})
