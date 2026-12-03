// @vitest-environment node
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

it.each([[false, false], [true, false], [false, true]])('enforces reversed group dependencies (first agent fails: %s, real loop: %s)', async (firstFails, realLoop) => {
  const handlers = new Map()
  vi.spyOn(ipcMain, 'handle').mockImplementation((name, handler) => handlers.set(name, handler))
  agentIpc.register()

  const agents = [
    { id: 'c', name: 'Cathy', providerId: 'test', modelId: 'test-model' },
    { id: 'b', name: 'Bob', providerId: 'test', modelId: 'test-model' },
    { id: 'a', name: 'Alice', providerId: 'test', modelId: 'test-model', requiredSkillIds: ['jira'] },
  ]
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
  const requests = []
  const dispatchResponse = {
      choices: [{ message: { content: JSON.stringify({
        executionMode: 'sequential',
        dispatched: [
          { agentName: 'Cathy', assignedTask: 'Use Bob result', dependsOn: ['Bob'] },
          { agentName: 'Bob', assignedTask: 'Use Alice result', dependsOn: ['Alice'] },
          { agentName: 'Alice', assignedTask: 'Start', dependsOn: [] },
        ],
      }) } }],
  }
  vi.spyOn(OpenAIClient.prototype, 'getClient').mockImplementation(function () {
    if (this.config._scenario === 'dispatch-group-tasks') {
      return { chat: { completions: { create: async () => dispatchResponse } } }
    }
    if (this.config._scenario === 'notification-summary') {
      return { chat: { completions: { create: async () => ({ choices: [{ message: { content: 'Completed' } }] }) } } }
    }
    return { chat: { completions: { create: async params => {
      requests.push(params)
      const id = ['a', 'b', 'c'][requests.length - 1]
      return (async function * () {
        yield { choices: [{ delta: { content: `result-from-${id}` }, finish_reason: 'stop' }] }
      })()
    } } } }
  })
  const seen = []
  if (!realLoop) vi.spyOn(AgentLoop.prototype, 'run').mockImplementation(async function (messages, _agents, _skills, onChunk, _attachments, prompts) {
    seen.push({ id: prompts.systemAgentId, messages, assignedTask: prompts.assignedTask })
    if (firstFails && prompts.systemAgentId === 'a') throw new Error('Agent failed')
    if (prompts.systemAgentId === 'a') this.loadedSkills = new Map([['jira', 'Jira instructions']])
    onChunk({ type: 'text', text: `result-from-${prompts.systemAgentId}` })
    return {}
  })
  let finish
  const completed = new Promise(resolve => { finish = resolve })
  const chunks = []
  const sender = {
    isDestroyed: () => false,
    send: (channel, data) => {
      if (channel !== 'agent:chunk') return
      chunks.push(data.chunk)
      if (['send_message_complete', 'send_message_error'].includes(data.chunk.type)) finish()
    },
  }
  await handlers.get('agent:send-message')({ sender }, {
    chatId: 'sequential-test',
    messages: [
      { role: 'assistant', content: 'earlier-reply PRIVATE-LOG', _peerContent: 'earlier-reply', _agentId: 'a' },
      { role: 'user', content: 'Please process this.' },
    ],
    groupIds: ['c', 'b', 'a'],
    isGroup: true,
    text: 'Please process this.',
    enabledSkills: [{ id: 'jira', name: 'Jira', systemPrompt: 'Jira instructions' }],
    targetChatMeta: { groupAudienceMode: 'all', maxAgentRounds: 1 },
  })
  await Promise.race([completed, new Promise((_, reject) => setTimeout(() => reject(new Error('Group send timed out')), 5000))])
  expect(chunks.find(chunk => chunk.type === 'send_message_error')).toBeUndefined()
  if (realLoop) {
    expect(requests).toHaveLength(3)
    const bobMessages = JSON.stringify(requests[1].messages)
    const cathyMessages = JSON.stringify(requests[2].messages)
    expect(bobMessages).toContain('Use Alice result')
    expect(bobMessages).toContain('result-from-a')
    expect(bobMessages).toContain('Write ONLY')
    expect(bobMessages).not.toContain('PRIVATE-LOG')
    expect(cathyMessages).toContain('Use Bob result')
    expect(cathyMessages).toContain('result-from-b')
    return
  }
  if (firstFails) {
    expect(seen.map(item => item.id)).toEqual(['a'])
    expect(chunks.filter(chunk => chunk.type === 'agent_error').map(chunk => chunk.agentId).sort()).toEqual(['a', 'b', 'c'])
    return
  }
  expect(seen.map(item => item.id)).toEqual(['a', 'b', 'c'])
  expect(JSON.stringify(seen[1].messages)).toContain('result-from-a')
  expect(JSON.stringify(seen[2].messages)).toContain('result-from-b')
  expect(seen[1].assignedTask).toContain('Use Alice result')
  expect(seen[1].messages.at(-1).content).toContain('result-from-a')
  expect(JSON.stringify(seen[1].messages)).toContain('[Alice]: earlier-reply')
  expect(JSON.stringify(seen[1].messages)).not.toContain('PRIVATE-LOG')
  expect(seen[1].messages.at(-1).content).toContain('Write ONLY')
  expect(seen[2].assignedTask).toContain('Use Bob result')
  expect(seen[2].messages.at(-1).content).toContain('result-from-b')
  expect(JSON.stringify(seen[1].messages)).not.toContain('Jira instructions')

  const singleCompleted = new Promise(resolve => { finish = resolve })
  await handlers.get('agent:send-message')({ sender }, {
    chatId: 'sequential-test',
    messages: [{ role: 'user', content: 'Another question' }],
    groupIds: [],
    isGroup: false,
    text: 'Another question',
    enabledSkills: [{ id: 'jira', name: 'Jira', systemPrompt: 'Jira instructions' }],
    targetChatMeta: { systemAgentId: 'a' },
  })
  await Promise.race([singleCompleted, new Promise((_, reject) => setTimeout(() => reject(new Error('Single send timed out')), 5000))])
  expect(seen.at(-1).id).toBe('a')
  expect(JSON.stringify(seen.at(-1).messages)).toContain('Jira instructions')
})
