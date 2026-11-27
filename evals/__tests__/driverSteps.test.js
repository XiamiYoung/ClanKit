import { describe, it, expect } from 'vitest'
import { createRequire } from 'module'
import * as builders from '../../src/utils/chatSendPayload.mjs'
const require = createRequire(import.meta.url)
const { runScenario } = require('../driver/appDriver.cjs')

const agent = id => ({ id, name: id, description: '', prompt: 'p' })
const scenario = userTurns => ({ agents: [agent('mira'), agent('theo')], chat: { type: 'single', agentIds: ['mira'], mode: 'chat' }, userTurns })
const chat = { id: 'chat-1', mode: 'chat', title: 'eval' }

// Answers every send with "reply N" for whichever agent and chat the payload names.
function echoInvoke() {
  const calls = []
  let count = 0
  const invoke = async (channel, payload, onSend) => {
    if (channel !== 'agent:send-message') return { success: true }
    calls.push({ channel, payload })
    const text = `reply ${++count}`
    const agentId = payload.groupIds[0]
    setTimeout(() => [
      { type: 'agent_start', agentId }, { type: 'text', text, agentId }, { type: 'agent_end', agentId }, { type: 'send_message_complete' },
    ].forEach(chunk => onSend('agent:chunk', { chatId: payload.chatId, chunk })), 1)
    return { success: true }
  }
  return { invoke, calls }
}
const run = (invoke, userTurns, extra = {}) => runScenario({ invoke, builders, scenario: scenario(userTurns), chat: { ...chat }, timeoutMs: 2000, ...extra })

describe('setMode step', () => {
  it('switches the chat mode for later sends and announces the switch once', async () => {
    const { invoke, calls } = echoInvoke()
    const changed = []
    const result = await run(invoke, ['hi', { setMode: 'productivity' }, 'read it', 'again'], { workingPath: '/w', onChatChanged: c => changed.push(c) })
    const metas = calls.map(call => call.payload.targetChatMeta)
    expect(metas.map(m => m.mode)).toEqual(['chat', 'productivity', 'productivity'])
    expect(metas[0].chatWorkingPath).toBeNull()
    expect(metas[1].chatWorkingPath).toBe('/w')
    expect(metas[1].modeTransitionPending).toMatchObject({ from: 'chat', to: 'productivity' })
    expect(metas[2].modeTransitionPending).toBeNull()
    expect(changed[0]).toMatchObject({ id: 'chat-1', mode: 'productivity', workingPath: '/w' })
    expect(result.turns).toHaveLength(3)
  })
})

describe('newChat step', () => {
  it('continues in an empty chat with the named agent', async () => {
    const { invoke, calls } = echoInvoke()
    const saved = []
    const result = await run(invoke, ['tell', { newChat: { agentId: 'theo' } }, 'ask'], {
      openChat: agentId => ({ id: `chat-${agentId}`, mode: 'chat', title: 'second' }),
      onTurnSaved: (messages, chatId) => saved.push([chatId, messages.map(m => m.content)]),
    })
    expect(calls[1].payload).toMatchObject({ chatId: 'chat-theo', groupIds: ['theo'], targetChatMeta: { systemAgentId: 'theo' } })
    expect(calls[1].payload.messages.map(m => m.content)).toEqual(['ask'])
    expect(saved).toEqual([['chat-1', ['tell', 'reply 1']], ['chat-theo', ['ask', 'reply 2']]])
    expect(result.turns.map(t => t.response)).toEqual(['reply 1', 'reply 2'])
  })
})

describe('awaitMemory step', () => {
  it('waits for the extraction and records what was remembered', async () => {
    const { invoke } = echoInvoke()
    const seen = []
    const result = await run(invoke, ['tell', { awaitMemory: true }, 'ask'], { awaitMemory: async chatId => { seen.push(chatId); return { memories: { mira: 'likes tea' } } } })
    expect(seen).toEqual(['chat-1'])
    expect(result.events).toContainEqual({ turn: 1, type: 'memory', memories: { mira: 'likes tea' } })
  })
})

describe('stored history', () => {
  it('sends messages already on disk without saving them again', async () => {
    const { invoke, calls } = echoInvoke()
    const saved = []
    const stored = [{ id: 'old-1', role: 'user', content: 'old question', timestamp: 1 }, { id: 'old-2', role: 'assistant', content: 'old answer', timestamp: 2, agentId: 'mira' }]
    await run(invoke, ['new'], { stored, onTurnSaved: messages => saved.push(...messages.map(m => m.content)) })
    expect(calls[0].payload.messages.map(m => m.content)).toEqual(['old question', 'old answer', 'new'])
    expect(saved).toEqual(['new', 'reply 1'])
  })
})
