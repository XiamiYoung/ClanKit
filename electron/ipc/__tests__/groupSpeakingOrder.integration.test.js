// @vitest-environment node
// An agent that hands work to several others: they speak in the order the router gives.
import { afterEach, expect, it, vi } from 'vitest'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const { ipcMain } = require('electron')
const ds = require('../../lib/dataStore')
const { AgentLoop } = require('../../agent/agentLoop')
const { OpenAIClient } = require('../../agent/core/OpenAIClient')
const agentIpc = require('../agent')

afterEach(() => {
  vi.restoreAllMocks()
  agentIpc.chatLoadedSkills.clear()
})

it('runs the addressed agents in the router’s order, not by name', async () => {
  const handlers = new Map()
  vi.spyOn(ipcMain, 'handle').mockImplementation((name, handler) => handlers.set(name, handler))
  agentIpc.register()

  const agents = ['Publisher', 'Reviewer', 'Writer', 'Planner'].map(name => ({ id: name.toLowerCase(), name, providerId: 'test', modelId: 'test-model' }))
  const config = {
    defaultProvider: 'test',
    providers: [{ id: 'test', type: 'custom', apiKey: 'test', baseURL: 'http://localhost:12345', model: 'test-model' }],
    utilityModel: { provider: 'custom', model: 'test-model' },
  }
  vi.spyOn(ds, 'paths').mockReturnValue({
    DATA_DIR: 'test', CONFIG_FILE: 'config', MCP_SERVERS_FILE: 'mcp',
    TOOLS_FILE: 'tools', KNOWLEDGE_FILE: 'knowledge', AGENT_ARTIFACTS_DIR: 'artifacts',
  })
  vi.spyOn(ds, 'readAgentsCompat').mockReturnValue({ agents: { items: agents } })
  vi.spyOn(ds, 'readJSON').mockImplementation((file, fallback) => file === 'config' ? config : fallback)
  const routerPrompts = []
  vi.spyOn(OpenAIClient.prototype, 'getClient').mockImplementation(function () {
    const scenario = this.config._scenario
    return { chat: { completions: { create: async params => {
      if (scenario === 'resolve-addressees') {
        routerPrompts.push(params.messages[0].content)
        // A name the router repeats or invents must not add a turn.
        return { choices: [{ message: { content: '["Writer","reviewer","Writer","Nobody","Publisher"]' } }] }
      }
      return { choices: [{ message: { content: 'Completed' } }] }
    } } } }
  })
  const order = []
  vi.spyOn(AgentLoop.prototype, 'run').mockImplementation(async function (_messages, _agents, _skills, onChunk, _attachments, prompts) {
    order.push(prompts.systemAgentId)
    onChunk({ type: 'text', text: prompts.systemAgentId === 'planner' ? '@Writer drafts, then @Reviewer reviews, then @Publisher announces.' : 'Done.' })
    return {}
  })
  let finish
  const completed = new Promise(resolve => { finish = resolve })
  const sender = {
    isDestroyed: () => false,
    send: (channel, data) => {
      if (channel === 'agent:chunk' && ['send_message_complete', 'send_message_error'].includes(data.chunk.type)) finish()
    },
  }
  await handlers.get('agent:send-message')({ sender }, {
    chatId: 'speaking-order-test',
    messages: [{ role: 'user', content: '@Planner plan the guide.' }],
    groupIds: agents.map(a => a.id),
    isGroup: true,
    text: '@Planner plan the guide.',
    enabledSkills: [],
    targetChatMeta: { maxAgentRounds: 2 },
  })
  await Promise.race([completed, new Promise((_, reject) => setTimeout(() => reject(new Error('Group send timed out')), 5000))])

  expect(order).toEqual(['planner', 'writer', 'reviewer', 'publisher'])
  expect(routerPrompts[0]).toMatch(/order they should speak/i)
  // Waiting for one's turn is not being told to stay silent.
  expect(routerPrompts[0]).toMatch(/act after another participant .* also addressed/i)
})
