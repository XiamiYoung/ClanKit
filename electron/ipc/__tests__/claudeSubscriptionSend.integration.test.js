// @vitest-environment node
// A send from the chat window, through the real agent loop, to the point where Claude is called.
import { afterAll, afterEach, expect, it, vi } from 'vitest'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
const require = createRequire(import.meta.url)
const { ipcMain } = require('electron')
const ds = require('../../lib/dataStore')
const chatStore = require('../../chat/ChatStore')
const subscription = require('../../agent/claudeSubscription/runTurn')
const agentIpc = require('../agent')

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-sub-send-'))
// The stores keep their databases open, so removal can fail on Windows.
afterAll(() => { try { fs.rmSync(root, { recursive: true, force: true }) } catch {} })
afterEach(() => { vi.restoreAllMocks(); agentIpc.chatLoadedSkills.clear() })

async function send(isGroup) {
  const handlers = new Map()
  vi.spyOn(ipcMain, 'handle').mockImplementation((name, handler) => handlers.set(name, handler))
  agentIpc.register()
  const agents = [{ id: 'a', name: 'Ada', providerId: 'p', modelId: 'haiku' }]
  const config = { providers: [{ id: 'p', type: 'claude_subscription', model: 'haiku', settings: { executablePath: '/x/claude' } }] }
  const file = name => path.join(root, name)
  vi.spyOn(ds, 'paths').mockReturnValue({
    DATA_DIR: root, CONFIG_FILE: 'config', MCP_SERVERS_FILE: 'mcp', TOOLS_FILE: 'tools', KNOWLEDGE_FILE: 'knowledge',
    AGENT_ARTIFACTS_DIR: file('artifacts'), MEMORY_DIR: file('memory'), AGENT_MEMORY_DIR: file('memory'),
  })
  vi.spyOn(ds, 'readAgentsCompat').mockReturnValue({ agents: { items: agents } })
  vi.spyOn(ds, 'readJSON').mockImplementation((name, fallback) => name === 'config' ? config : fallback)
  const accumulateUsage = vi.fn()
  vi.spyOn(chatStore, 'getInstance').mockReturnValue({ accumulateUsage })
  const runTurn = vi.spyOn(subscription, 'runTurn').mockImplementation(async ({ onChunk }) => {
    onChunk({ type: 'text', text: 'Hi' })
    return { text: 'Hi', contextWindow: 200000, usage: { inputTokens: 10, outputTokens: 2, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, estimated: false } }
  })

  const chunks = []
  let finish
  const completed = new Promise(resolve => { finish = resolve })
  const sender = { isDestroyed: () => false, send: (_channel, data) => {
    chunks.push(data.chunk)
    if (['send_message_complete', 'send_message_error'].includes(data.chunk?.type)) finish()
  } }
  await handlers.get('agent:send-message')({ sender }, {
    chatId: `send-${isGroup}`, messages: [{ role: 'user', content: 'hello' }], groupIds: isGroup ? ['a'] : [], isGroup,
    text: 'hello', enabledSkills: [], targetChatMeta: { systemAgentId: 'a', groupAudienceMode: 'all', maxAgentRounds: 1 },
  })
  await Promise.race([completed, new Promise((_, reject) => setTimeout(() => reject(new Error('send timed out')), 10000))])
  return { chunks, runTurn, accumulateUsage }
}

it('answers a single chat through the subscription', async () => {
  const { chunks, runTurn, accumulateUsage } = await send(false)
  expect(chunks.filter(c => c.type === 'agent_error')).toEqual([])
  expect(runTurn).toHaveBeenCalledTimes(1)
  expect(runTurn.mock.calls[0][0]).toMatchObject({ executablePath: '/x/claude', model: 'haiku', cwd: path.join(root, 'claude-subscription', 'cwd') })
  expect(chunks).toContainEqual(expect.objectContaining({ type: 'text', text: 'Hi', agentId: 'a' }))
  expect(chunks).toContainEqual(expect.objectContaining({ type: 'context_update' }))
  await vi.waitFor(() => expect(accumulateUsage).toHaveBeenCalledWith(
    'send-false', expect.objectContaining({ inputTokens: 10, outputTokens: 2 }), 'claude_subscription', 'haiku'))
  // Nothing was written outside the temporary data directory.
  expect(fs.existsSync(path.join(root, 'claude-subscription', 'cwd'))).toBe(true)
})

it('refuses a group chat without calling Claude', async () => {
  const { chunks, runTurn } = await send(true)
  expect(runTurn).not.toHaveBeenCalled()
  expect(chunks).toContainEqual(expect.objectContaining({ type: 'agent_error', errorCode: 'claude_subscription.not_permitted' }))
})
