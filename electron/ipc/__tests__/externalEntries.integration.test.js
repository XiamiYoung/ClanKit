// @vitest-environment node
// Messaging and scheduled runs get the same agent context as the chat window.
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { createRequire } from 'node:module'
import fs from 'fs'
import os from 'os'
import path from 'path'

const require = createRequire(import.meta.url)
const ds = require('../../lib/dataStore')
const knowledge = require('../knowledge')
const chatStoreModule = require('../../chat/ChatStore')
const { AgentLoop } = require('../../agent/agentLoop')

let dir, history, seen, queryRag, router, scheduler

const agent = {
  id: 'a1', name: 'Ada', type: 'system', prompt: 'You are Ada.', providerId: 'p', modelId: 'm',
  requiredSkillIds: ['jira'], requiredMcpServerIds: ['mcp1'], requiredToolIds: ['t1'], requiredKnowledgeBaseIds: ['kb1'],
}
const owner = { id: 'u1', name: 'Owner', type: 'user', isDefault: true, prompt: 'private owner notes', identityCard: 'private card' }

beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'external-entry-'))
  fs.mkdirSync(path.join(dir, 'skills', 'jira'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'skills', 'jira', 'SKILL.md'), '---\nname: Jira\ndescription: tickets\n---\nbody')
  const config = {
    skillsPath: path.join(dir, 'skills'), defaultProvider: 'p',
    providers: [{ id: 'p', type: 'custom', apiKey: 'k', baseURL: 'http://localhost:1', model: 'm' }],
  }
  const files = {
    config,
    mcp: [{ id: 'mcp1', name: 'srv' }, { id: 'mcp2', name: 'other' }],
    tools: [{ id: 't1', name: 'hook', type: 'http' }, { id: 't2', name: 'other', type: 'http' }],
    knowledge: { knowledgeBases: { kb1: { enabled: true } } },
  }
  vi.spyOn(ds, 'paths').mockReturnValue({
    DATA_DIR: dir, CONFIG_FILE: 'config', MCP_SERVERS_FILE: 'mcp', TOOLS_FILE: 'tools',
    KNOWLEDGE_FILE: 'knowledge', AGENT_ARTIFACTS_DIR: dir, MEMORY_DIR: dir, AGENT_MEMORY_DIR: dir,
  })
  vi.spyOn(ds, 'readJSON').mockImplementation((file, fallback) => files[file] ?? fallback)
  vi.spyOn(ds, 'readAgentsCompat').mockReturnValue({ agents: { items: [agent, owner] } })
  queryRag = vi.spyOn(knowledge, 'queryRAG').mockResolvedValue({ success: true, matches: [{ score: 1, text: 'passage' }] })
  vi.spyOn(chatStoreModule, 'getInstance').mockReturnValue({
    getMessages: () => history,
    getChatMeta: () => ({ id: 'c1', systemAgentId: 'a1' }),
    appendMessage: () => {}, removeMessage: () => {},
  })
  vi.spyOn(AgentLoop.prototype, 'run').mockImplementation(async function (messages, _agents, skills, onChunk, _att, prompts, mcp, tools, rag) {
    seen = { messages, skills, prompts, mcp, tools, rag }
    onChunk({ type: 'text', text: 'ok' })
  })
  router = require('../../im-bridge/message-router')
  scheduler = require('../../task-scheduler')
})

afterAll(() => { vi.restoreAllMocks(); fs.rmSync(dir, { recursive: true, force: true }) })
beforeEach(() => { seen = null; history = [] })

function expectAssignedCapabilities() {
  expect(seen.skills.map(s => s.id)).toContain('jira')
  expect(seen.mcp.map(s => s.id)).toEqual(['mcp1'])
  expect(seen.tools.map(t => t.id)).toEqual(['t1'])
  expect(seen.rag).toEqual([{ score: 1, text: 'passage' }])
}

it('gives a messaging turn the assigned capabilities and the compacted history', async () => {
  history = [
    { role: 'user', content: 'dropped by compaction' },
    { role: 'user', content: '[Context compaction requested]', compaction: true, _compactionAgentId: null },
    { role: 'assistant', content: 'summary so far', compaction: true, _compactionAgentId: null },
    { role: 'assistant', content: 'colleague view', agentId: 'other' },
    { role: 'user', content: 'what about the tickets?' },
  ]
  await router.routeMessage({ chatId: 'c1', userText: 'what about the tickets?', sendToIM: async () => {}, notifyRenderer: () => {} })

  expectAssignedCapabilities()
  const sent = JSON.stringify(seen.messages)
  expect(sent).not.toContain('dropped by compaction')
  expect(sent).toContain('summary so far')
  expect(sent).toContain('[Agent]: colleague view')
  expect(Object.keys(seen.messages[0]).sort()).toEqual(['content', 'role'])
  expect(queryRag.mock.calls.at(-1)[0].query).toBe('what about the tickets?')
})

it('shows another agent only the shareable part of a reply', async () => {
  const reply = { role: 'assistant', content: 'done PRIVATE-LOG', _peerContent: 'done', _agentId: 'writer' }
  for (const groupIds of [[], ['a1', 'writer']]) {
    const context = await require('../agent').buildExternalContext({
      agent, groupIds, messages: [{ role: 'user', content: 'q' }, reply, { role: 'user', content: 'and you?' }], userId: '__im_user__', config: ds.readJSON('config', {}),
    })
    const sent = JSON.stringify(context.messages)
    expect(sent).not.toContain('PRIVATE-LOG')
    expect(sent).toContain(']: done')
    expect(sent).not.toContain('_peerContent')
  }
  const own = await require('../agent').buildExternalContext({
    agent, groupIds: [], messages: [{ ...reply, _agentId: 'a1' }, { role: 'user', content: 'again' }], userId: '__im_user__', config: ds.readJSON('config', {}),
  })
  expect(JSON.stringify(own.messages)).toContain('PRIVATE-LOG')
})

it('never gives an outside sender the owner’s profile', async () => {
  history = [{ role: 'user', content: 'hello there' }]
  await router.routeMessage({ chatId: 'c1', userText: 'hello there', sendToIM: async () => {}, notifyRenderer: () => {} })
  expect(seen.prompts.userAgentId).toBe('__im_user__')
  expect(JSON.stringify(seen.prompts)).not.toContain('private')
  expect(seen.prompts.userAgentName).toBeFalsy()
})

it('gives a scheduled step the assigned capabilities', async () => {
  const config = ds.readJSON('config', {})
  await scheduler.runAgentStep(agent, 'summarise open tickets', config, dir, '', config.skillsPath, '', undefined)

  expectAssignedCapabilities()
  expect(seen.messages).toEqual([{ role: 'user', content: 'summarise open tickets' }])
  expect(seen.prompts.userAgentId).toBe('__task_user__')
})

it('gives an agent with nothing assigned no skills, MCP servers, tools or knowledge', async () => {
  const bare = { id: 'a1', name: 'Ada', prompt: 'You are Ada.' }
  for (const groupIds of [[], ['a1', 'a2']]) {
    const context = await require('../agent').buildExternalContext({
      agent: bare, groupIds, messages: [{ role: 'user', content: 'tickets?' }], userId: '__im_user__', config: ds.readJSON('config', {}),
    })
    expect(context.mcpServers).toEqual([])
    expect(context.httpTools).toEqual([])
    expect(context.ragContext).toBeNull()
    expect(context.enabledSkills.map(s => s.id)).not.toContain('jira')
  }
})

it('replays a stored image in a messaging chat, unless the model rejected it', async () => {
  const attachments = [{ type: 'image', name: 'p.png', preview: 'data:image/png;base64,QUJD' }]
  for (const [errorDetail, kept] of [['fetch failed', true], ['400 image input is not supported', false]]) {
    history = [
      { role: 'user', content: 'see this', attachments },
      { role: 'assistant', content: '', isError: true, errorDetail },
      { role: 'user', content: 'and now?' },
    ]
    await router.routeMessage({ chatId: 'c1', userText: 'and now?', sendToIM: async () => {}, notifyRenderer: () => {} })
    expect(seen.messages.some(m => m.attachments)).toBe(kept)
  }
})

it('asks an agent that revised its work to hand it back for another check', () => {
  const messages = [{ role: 'assistant', content: '[Bo]: please fix it' }]
  require('../agent').handOver(messages, 'Ada', '@Bo')
  expect(messages[0].content).toContain('revised')
  expect(messages[0].content).toContain('end your turn with @Bo')
})

it('keeps an agent\'s own tool calls as data and hides them from another agent', async () => {
  const own = { role: 'assistant', content: 'mine', _agentId: 'a1', toolCalls: [{ name: 't', input: {}, output: 'OWN', ok: true }] }
  const toolOnly = { role: 'assistant', content: '', _agentId: 'a1', toolCalls: [{ name: 't', input: {}, output: 'ONLY', ok: true }] }
  const peer = { role: 'assistant', content: 'theirs', _agentId: 'writer', _peerContent: 'theirs + shared record', toolCalls: [{ name: 't', input: {}, output: 'PEER-PRIVATE', ok: true }] }
  const messages = [{ role: 'user', content: 'q' }, own, toolOnly, peer, { role: 'user', content: 'next' }]
  const context = await require('../agent').buildExternalContext({ agent, messages, userId: '__im_user__', config: ds.readJSON('config', {}) })
  expect(context.messages[1].toolCalls).toEqual(own.toolCalls)
  expect(context.messages[2].toolCalls).toEqual(toolOnly.toolCalls)
  expect(context.messages[3].content).toContain('theirs + shared record')
  expect(JSON.stringify(context.messages)).not.toContain('PEER-PRIVATE')
})
