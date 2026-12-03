// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
const require = createRequire(import.meta.url)
const { ipcMain } = require('electron')
const ds = require('../../lib/dataStore')
const { AgentLoop } = require('../../agent/agentLoop')
const { OpenAIClient } = require('../../agent/core/OpenAIClient')
const agentIpc = require('../agent')
const externalTurn = require('../externalTurn')
const { createSessionStore } = require('../../agent/external/sessionStore')

let dir
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clank-ext-')) })
afterEach(() => {
  vi.restoreAllMocks()
  agentIpc.chatLoadedSkills.clear()
  // Windows cannot delete the directory while a store still has its database open.
  for (const store of ['../../agent/AgentStore', '../../agent/TaskStore', '../../chat/ChatStore', '../../memory/memoryStore']) require(store)._reset()
  fs.rmSync(dir, { recursive: true, force: true })
})

const agents = [
  { id: 'x', name: 'Cody', providerId: 'cx', modelId: null },
  { id: 'b', name: 'Bob', providerId: 'test', modelId: 'test-model' },
]
const config = {
  defaultProvider: 'test',
  providers: [
    { id: 'test', type: 'custom', apiKey: 'test', baseURL: 'http://localhost:12345', model: 'test-model' },
    { id: 'cx', type: 'codex', settings: { mode: 'read-only', sourceProviderId: 'test' } },
  ],
  utilityModel: { provider: 'custom', model: 'test-model' },
}

/** A runner standing in for the tool. `script(runner, text)` produces the reply of one turn. */
function fakeRunners(script, { resumed } = {}) {
  const runners = []
  vi.spyOn(externalTurn.deps, 'createRunner').mockImplementation(options => {
    const session = `session-${runners.length}`
    const runner = {
      options, prompts: [], steers: [], stopped: false, disposed: false, supportsSteering: true,
      open: async () => ({ sessionId: options.sessionId || session, resumed: resumed ?? !!options.sessionId }),
      prompt: async text => {
        runner.prompts.push(text)
        return (await script(runner, text)) || { stopReason: 'end_turn' }
      },
      steer: async text => { runner.steers.push(text); return { outcome: 'injected' } },
      stop: () => { runner.stopped = true; runner.release?.() },
      isAwaitingPermission: () => false,
      resolvePermission: () => {},
      dispose: async () => { runner.disposed = true },
    }
    runners.push(runner)
    return runner
  })
  return runners
}

function setup({ builtinReply = () => 'noted' } = {}) {
  const handlers = new Map()
  vi.spyOn(ipcMain, 'handle').mockImplementation((name, handler) => handlers.set(name, handler))
  agentIpc.register()
  vi.spyOn(ds, 'paths').mockReturnValue({
    DATA_DIR: dir, CONFIG_FILE: 'config', MCP_SERVERS_FILE: 'mcp',
    TOOLS_FILE: 'tools', KNOWLEDGE_FILE: 'knowledge', AGENT_ARTIFACTS_DIR: dir, MEMORY_DIR: dir,
  })
  vi.spyOn(ds, 'readAgentsCompat').mockReturnValue({ agents: { items: agents } })
  vi.spyOn(ds, 'readJSON').mockImplementation((file, fallback) => file === 'config' ? config : fallback)
  vi.spyOn(OpenAIClient.prototype, 'getClient').mockImplementation(() => ({
    chat: { completions: { create: async () => ({ choices: [{ message: { content: '{}' } }] }) } },
  }))
  const builtin = []
  vi.spyOn(AgentLoop.prototype, 'run').mockImplementation(async function (messages, _a, _s, onChunk) {
    builtin.push(messages)
    onChunk({ type: 'text', text: builtinReply(builtin.length) })
    return {}
  })

  const chunks = []
  let finish
  const sender = {
    isDestroyed: () => false,
    send: (channel, data) => {
      if (channel !== 'agent:chunk') return
      chunks.push(data.chunk)
      if (['send_message_complete', 'send_message_error'].includes(data.chunk.type)) finish?.()
    },
  }
  const invoke = (name, ...args) => handlers.get(name)({ sender }, ...args)
  const send = async (over = {}, meta = {}) => {
    const done = new Promise(resolve => { finish = resolve })
    await invoke('agent:send-message', {
      chatId: 'ext-chat', messages: [{ role: 'user', content: '@Cody plan this', _messageId: 'm1' }],
      groupIds: ['x', 'b'], isGroup: true, text: '@Cody plan this', enabledSkills: [],
      targetChatMeta: { externalWorkingPath: dir, ...meta },
      ...over,
    })
    await Promise.race([done, new Promise((_, reject) => setTimeout(() => reject(new Error('Send timed out')), 5000))])
  }
  return { chunks, builtin, send, invoke }
}

const say = text => async runner => { runner.options.onChunk({ type: 'text', text }) }
const types = (chunks, agentId) => chunks.filter(chunk => chunk.agentId === agentId).map(chunk => chunk.type)

describe('external members in chats', () => {
  it('runs a built-in member on the model this chat chose, in new and added replies', async () => {
    fakeRunners(say('done'))
    const { send, invoke } = setup()
    const models = []
    AgentLoop.prototype.run.mockImplementation(async function (_m, _a, _s, onChunk) {
      models.push(this.config.customModel)
      onChunk({ type: 'text', text: 'noted' })
      return {}
    })
    const meta = { agentOverrides: { b: { modelId: 'chat-model' } } }
    const messages = [{ role: 'user', content: '@Bob plan this', _messageId: 'm1' }]
    await send({ text: '@Bob plan this', messages }, meta)
    await invoke('agent:run-additional', { chatId: 'ext-chat', messages, agentIds: ['b'], groupIds: ['x', 'b'], targetChatMeta: meta, enabledSkills: [] })
    await send({ text: '@Bob plan this', messages })
    expect(models).toEqual(['chat-model', 'chat-model', 'test-model'])
  })

  it('gives a built-in member its saved thinking level, or the one this chat chose', async () => {
    fakeRunners(say('done'))
    const { send, invoke } = setup()
    const saved = agents.find(agent => agent.id === 'b')
    const before = saved.externalOptions
    saved.externalOptions = { effort: 'low' }
    const levels = []
    AgentLoop.prototype.run.mockImplementation(async function (_m, _a, _s, onChunk) {
      levels.push(this.config.reasoningEffort ?? null)
      onChunk({ type: 'text', text: 'noted' })
      return {}
    })
    const messages = [{ role: 'user', content: '@Bob plan this', _messageId: 'm1' }]
    const chosen = { agentOverrides: { b: { effort: 'high' } } }
    try {
      await send({ text: '@Bob plan this', messages })
      await send({ text: '@Bob plan this', messages }, chosen)
      await invoke('agent:run-additional', { chatId: 'ext-chat', messages, agentIds: ['b'], groupIds: ['x', 'b'], targetChatMeta: chosen, enabledSkills: [] })
      // The chat can also return to the model's own default.
      await send({ text: '@Bob plan this', messages }, { agentOverrides: { b: { effort: null } } })
      await invoke('agent:run', { chatId: 'ext-chat', messages, config: { providers: [{ id: 'test', type: 'custom', apiKey: 'k', baseURL: 'http://localhost:1' }], defaultProvider: 'test', customModel: 'test-model' }, agentPrompts: { systemAgentId: 'b' } })
      expect(levels).toEqual(['low', 'high', 'high', null, 'low'])
    } finally { saved.externalOptions = before }
  })

  it('applies the switches and model of one chat without changing the member', async () => {
    const runners = fakeRunners(say('done'))
    const { send } = setup()
    ds.readJSON.mockImplementation((file, fallback) => file === 'config' ? config : file === 'mcp' ? [{ id: 'assigned', name: 'Assigned', command: 'node' }] : fallback)
    agents[0].prompt = 'You are the definition'
    try {
      await send({}, { agentOverrides: { x: {
        modelId: 'chat-model', requiredMcpServerIds: ['assigned'],
        externalOptions: { sendAgentDefinition: false, sendMemory: false, useNativeMcp: false, useNativeSkills: false, sendClanKitTools: false, sendKnowledge: false },
      } } })
      const { options } = runners[0]
      expect(options.model).toBe('chat-model')
      expect(options.nativeMcp).toBe(false)
      expect(options.nativeSkills).toBe(false)
      expect(options.mcpServers.map(server => server.name)).toEqual(['clankit_assigned'])
      expect(options.systemPrompt || '').not.toContain('You are the definition')
      expect(options.bridgeTools).toEqual([])

      await send()
      expect(runners[1].options.model).toBeNull()
      expect(runners[1].options.nativeMcp).toBe(true)
      expect(runners[1].options.mcpServers).toEqual([])
      expect(runners[1].options.systemPrompt).toContain('You are the definition')
      expect(runners[1].options.bridgeTools.map(tool => tool.name)).toContain('read_memory')
    } finally { delete agents[0].prompt }
  })

  it('runs a member with the thinking effort of the agent or of one chat', async () => {
    const runners = fakeRunners(say('done'))
    const { send } = setup()
    agents[0].externalOptions = { effort: 'low' }
    try {
      await send()
      expect(runners[0].options.effort).toBe('low')
      await send({}, { agentOverrides: { x: { effort: 'high' } } })
      expect(runners[1].options.effort).toBe('high')
      // Another level can be set on the session; the tool default cannot be set back on it.
      expect(runners[1].options.sessionId).toBe('session-0')
      await send({}, { agentOverrides: { x: { effort: null } } })
      expect(runners[2].options.effort).toBeNull()
      expect(runners[2].options.sessionId).toBeNull()
    } finally { delete agents[0].externalOptions }
  })

  it('gives a member the memory of this chat in place of its own, without memory writing', async () => {
    const runners = fakeRunners(say('done'))
    const { send, invoke } = setup()
    const meta = { agentOverrides: { x: { memoryOverride: 'Only this chat knows teal' } } }
    await send({}, meta)
    expect(runners[0].prompts[0]).toContain('Only this chat knows teal')
    const names = runners[0].options.bridgeTools.map(tool => tool.name)
    expect(names).not.toContain('read_memory')
    expect(names).not.toContain('update_memory')

    // The session still holds the earlier memory, so a changed one starts a new session.
    await send({}, { agentOverrides: { x: { memoryOverride: 'Now it is amber' } } })
    expect(runners[1].options.sessionId).toBeNull()
    expect(runners[1].prompts[0]).toContain('Now it is amber')

    // Compaction runs without the window and reads the chat from disk.
    vi.spyOn(require('../../chat/ChatStore').ChatStore.prototype, 'getChatMeta').mockReturnValue({ groupAgentIds: ['x', 'b'], ...meta })
    await invoke('external:compact', { chatId: 'ext-chat', agentId: 'x' })
    expect(runners[2].options.bridgeTools.map(tool => tool.name)).not.toContain('update_memory')
  })

  it('routes an ambiguous follow-up to the last group speaker in API history', async () => {
    const runners = fakeRunners(say('done'))
    const { send, builtin } = setup()
    await send({ text: 'continue', messages: [
      { role: 'assistant', content: 'Earlier', _agentId: 'b' },
      { role: 'assistant', content: 'Latest', _agentId: 'x' },
      { role: 'user', content: 'continue' },
    ] })
    expect(runners).toHaveLength(1)
    expect(builtin).toHaveLength(0)
  })
  it('passes only assigned MCP servers and does not persist their credentials', async () => {
    const runners = fakeRunners(say('done'))
    const { send } = setup()
    const servers = [{ id: 'assigned', name: 'Assigned', command: 'node', env: { TOKEN: 'mcp-secret' } }, { id: 'other', name: 'Other', command: 'node' }]
    ds.readJSON.mockImplementation((file, fallback) => file === 'config' ? config : file === 'mcp' ? servers : fallback)
    agents[0].requiredMcpServerIds = ['assigned']
    try {
      await send()
      expect(runners[0].options.mcpServers).toHaveLength(1)
      expect(runners[0].options.mcpServers[0].name).toBe('clankit_assigned')
      const persisted = fs.readFileSync(path.join(dir, 'external-sessions.json'), 'utf8')
      expect(persisted).not.toContain('mcp-secret')
      agents[0].externalOptions = { sendClanKitMcp: false }
      await send()
      expect(runners[1].options.mcpServers).toEqual([])
      expect(runners[1].options.sessionId).toBeNull()
    } finally {
      delete agents[0].requiredMcpServerIds
      delete agents[0].externalOptions
    }
  })
  it('starts a new Claude Code session when native MCP is disabled', async () => {
    const runners = fakeRunners(say('done'))
    const { send } = setup()
    const oldType = config.providers[1].type
    config.providers[1].type = 'claude_code'
    try {
      await send()
      expect(runners[0].options.nativeMcp).toBe(true)
      expect(runners[0].options.nativeSkills).toBe(true)
      agents[0].externalOptions = { useNativeMcp: false }
      await send()
      expect(runners[1].options.nativeMcp).toBe(false)
      expect(runners[1].options.sessionId).toBeNull()
      agents[0].externalOptions = { useNativeSkills: false }
      await send()
      expect(runners[2].options).toMatchObject({ nativeMcp: true, nativeSkills: false, sessionId: null })
    } finally {
      config.providers[1].type = oldType
      delete agents[0].externalOptions
    }
  })
  it('passes assigned skills only to the selected Claude Code member', async () => {
    const runners = fakeRunners(say('done'))
    const { send } = setup()
    const oldType = config.providers[1].type
    config.providers[1].type = 'claude_code'
    agents[0].requiredSkillIds = ['s']
    try {
      await send({ enabledSkills: [{ id: 's', name: 'Assigned', systemPrompt: 'Skill instructions' }, { id: 'private', name: 'Private', systemPrompt: 'Other instructions' }] })
      const names = runners[0].options.bridgeTools.map(tool => tool.name)
      expect(names).toContain('load_skill')
      const load = runners[0].options.bridgeTools.find(tool => tool.name === 'load_skill')
      expect((await load.execute('1', { skillId: 's' })).content[0].text).toBe('Skill instructions')
      expect((await load.execute('1', { skillId: 'private' })).isError).toBe(true)
      expect(names).toEqual(expect.arrayContaining(['read_memory', 'update_memory']))
      agents[0].externalOptions = { sendClanKitSkills: false, sendMemory: false }
      await send({ enabledSkills: [{ id: 's', name: 'Assigned', systemPrompt: 'Skill instructions' }] })
      expect(runners[1].options.bridgeTools.map(tool => tool.name)).toEqual(['clankit_knowledge', 'fetch_newsfeed'])
      expect(runners[1].options.sessionId).toBeNull()
    } finally {
      config.providers[1].type = oldType
      delete agents[0].requiredSkillIds
      delete agents[0].externalOptions
    }
  })
  it('passes the member definition to its external session and replaces the session when it changes', async () => {
    const runners = fakeRunners(say('done'))
    const { send } = setup()
    agents[0].prompt = 'First definition'
    try {
      await send()
      expect(runners[0].options.systemPrompt).toContain('First definition')
      agents[0].prompt = 'Second definition'
      await send()
      expect(runners[1].options.systemPrompt).toContain('Second definition')
      expect(runners[1].options.sessionId).toBeNull()
      agents[0].externalOptions = { sendAgentDefinition: false }
      await send()
      expect(runners[2].options.systemPrompt).not.toContain('Second definition')
      expect(runners[2].options.sessionId).toBeNull()
    } finally {
      delete agents[0].prompt
      delete agents[0].externalOptions
    }
  })
  it('routes @mention between external and builtin members', async () => {
    const runners = fakeRunners(async (runner, text) => {
      runner.options.onChunk({ type: 'text', text: text.includes('looks good') ? 'done' : 'my plan, @Bob please review' })
    })
    const { chunks, builtin, send } = setup({ builtinReply: () => 'looks good @Cody' })
    await send()
    expect(chunks.find(chunk => chunk.type === 'send_message_error')).toBeUndefined()
    expect(builtin).toHaveLength(1)
    expect(JSON.stringify(builtin[0])).toContain('my plan, @Bob please review')
    expect(runners).toHaveLength(2)
    expect(runners[1].options.sessionId).toBe('session-0')
    expect(runners[1].prompts[0]).toContain('[Bob]: looks good @Cody')
    expect(runners[1].prompts[0]).not.toContain('plan this')
    expect(runners.every(runner => runner.disposed)).toBe(true)
    expect(types(chunks, 'x')).toEqual(expect.arrayContaining(['agent_start', 'steering_support', 'text', 'agent_end']))
    expect(agentIpc.activeLoops.size).toBe(0)
  })

  it('stop ends the external runner and no further round starts', async () => {
    let started
    const running = new Promise(resolve => { started = resolve })
    const runners = fakeRunners(runner => new Promise(resolve => {
      runner.options.onChunk({ type: 'text', text: 'working @Bob' })
      runner.release = () => resolve({ stopReason: 'cancelled' })
      started()
    }))
    const { builtin, send, invoke } = setup()
    const sent = send()
    await running
    await invoke('agent:stop', 'ext-chat')
    await sent
    expect(runners[0].stopped).toBe(true)
    expect(runners[0].disposed).toBe(true)
    expect(builtin).toHaveLength(0)
  })

  it('missing working path errors only that member', async () => {
    const runners = fakeRunners(say('hi'))
    const { chunks, builtin, send } = setup()
    await send({ text: '@all hi', messages: [{ role: 'user', content: '@all hi', _messageId: 'm1' }] }, { externalWorkingPath: null })
    expect(runners).toHaveLength(0)
    expect(chunks.find(chunk => chunk.type === 'agent_error')).toMatchObject({ agentId: 'x', errorCode: 'no_working_folder' })
    expect(types(chunks, 'x')).toContain('agent_end')
    expect(builtin).toHaveLength(1)
  })

  it('runner failure emits agent_error and agent_end', async () => {
    const runners = fakeRunners(async () => { throw Object.assign(new Error('Codex stopped unexpectedly.'), { code: 'adapter_crashed' }) })
    const { chunks, send } = setup()
    await send()
    expect(chunks.find(chunk => chunk.type === 'agent_error')).toMatchObject({ agentId: 'x', errorCode: 'adapter_crashed' })
    expect(types(chunks, 'x').at(-1)).toBe('agent_end')
    expect(runners[0].disposed).toBe(true)
    expect(createSessionStore(dir).get('ext-chat', 'x')).toMatchObject({ sessionId: 'session-0', delivered: [], pending: { ids: ['m1'] } })
    expect(agentIpc.activeLoops.size).toBe(0)
  })

  it('external agent needs no provider', async () => {
    fakeRunners(say('hello'))
    const { chunks, send } = setup()
    await send({ groupIds: [], isGroup: false, text: 'hello', messages: [{ role: 'user', content: 'hello', _messageId: 'm1' }] }, { systemAgentId: 'x' })
    expect(chunks.find(chunk => chunk.type === 'send_message_error')).toBeUndefined()
    expect(chunks.find(chunk => chunk.type === 'text')).toMatchObject({ agentId: 'x', text: 'hello' })
    expect(createSessionStore(dir).get('ext-chat', 'x')).toMatchObject({ backend: 'codex', sessionId: 'session-0', cwd: dir, delivered: ['m1'] })
  })

  it('says so when the previous session cannot be continued', async () => {
    const runners = fakeRunners(say('hello again'), { resumed: false })
    const { chunks, send } = setup()
    await send()
    await send()
    expect(chunks).toContainEqual(expect.objectContaining({ type: 'external_session_notice', kind: 'rebuilt' }))
    expect(runners[1].prompts[0]).toContain('plan this')
  })

  it('changing the provider starts a new session', async () => {
    createSessionStore(dir).set('ext-chat', 'x', { backend: 'codex', sessionId: 'old', cwd: dir, providerId: 'other', model: null, delivered: ['m1'] })
    const runners = fakeRunners(say('fresh'))
    const { send } = setup()
    await send()
    expect(runners[0].options.sessionId).toBeNull()
    expect(runners[0].prompts[0]).toContain('plan this')
  })

  it('passes the selected model to the external tool and starts a new session when it changes', async () => {
    createSessionStore(dir).set('ext-chat', 'x', { backend: 'codex', sessionId: 'old', cwd: dir, model: 'old-model', delivered: ['m1'] })
    const runners = fakeRunners(say('fresh'))
    const { send } = setup()
    agents[0].modelId = 'new-model'
    try {
      await send()
      expect(runners[0].options).toMatchObject({ backend: 'codex', model: 'new-model', providerId: null, sessionId: null })
      expect(runners[0].options.mode).toBeUndefined()
    } finally {
      agents[0].modelId = null
    }
  })

  it('leaves the member free to use its own tools and sub-agents', async () => {
    const runners = fakeRunners(say('done'))
    const { send } = setup()
    await send()
    const prompt = runners[0].prompts[0]
    expect(prompt).not.toMatch(/Write only your own reply/i)
    expect(prompt).toContain('does not restrict your own subagents')
    expect(prompt).toContain('@Bob')
  })

  describe('a message that names nobody', () => {
    const history = text => [
      { role: 'user', content: '@Cody plan this', _messageId: 'm1' },
      { role: 'assistant', agentId: 'x', content: 'The plan is ready.' },
      { role: 'user', content: text, _messageId: 'm2' },
    ]

    it('goes to the member whose message it quotes', async () => {
      const runners = fakeRunners(say('it was me'))
      const { builtin, send } = setup()
      const text = '> **Cody:** The plan is ready.\n\nHow do you know?'
      await send({ text, messages: history(text) })
      expect(runners).toHaveLength(1)
      expect(builtin).toHaveLength(0)
    })

    it('goes to the member who spoke last when no audience is chosen for it', async () => {
      const runners = fakeRunners(say('it was me'))
      const { builtin, send } = setup()
      config.utilityModel = { provider: config.providers[0].id, model: 'u' }
      const kept = { ...config.providers[0] }
      Object.assign(config.providers[0], { apiKey: 'k', baseURL: 'http://localhost:1' })
      try {
        await send({ text: 'How do you know?', messages: history('How do you know?') })
        expect(runners).toHaveLength(1)
        expect(builtin).toHaveLength(0)
      } finally {
        config.providers[0] = kept
        delete config.utilityModel
      }
    })
  })

  describe('steering', () => {
    function steerable() {
      let started
      const working = new Promise(resolve => { started = resolve })
      const runners = fakeRunners(runner => {
        if (runners.length > 1) { runner.options.onChunk({ type: 'text', text: 'done' }); return }
        runner.options.onChunk({ type: 'text', text: 'first part. ' })
        return new Promise(resolve => {
          runner.release = () => {
            runner.options.onChunk({ type: 'text', text: 'ok @Bob' })
            resolve({ stopReason: 'end_turn' })
          }
          started()
        })
      })
      return { working, runners }
    }

    it('steered message reaches the other members and is not resent to its target', async () => {
      const { working, runners } = steerable()
      const { builtin, chunks, send, invoke } = setup({ builtinReply: () => 'seen @Cody' })
      const sent = send()
      await working
      await expect(invoke('agent:steer', { chatId: 'ext-chat', agentId: 'x', messageId: 'm2', text: 'also check tests' })).resolves.toEqual({ success: true, outcome: 'injected' })
      runners[0].release()
      await sent
      expect(runners[0].steers).toEqual(['also check tests'])
      // The next member reads the reply split where the message was read.
      const history = JSON.stringify(builtin[0])
      const at = ['first part.', 'also check tests', 'ok @Bob'].map(text => history.indexOf(text))
      expect(at.every(index => index >= 0)).toBe(true)
      expect([...at].sort((a, b) => a - b)).toEqual(at)
      expect(chunks).toContainEqual(expect.objectContaining({ type: 'steer_applied', agentId: 'x', messageIds: ['m2'] }))
      expect(runners[1].prompts[0]).toContain('seen @Cody')
      expect(runners[1].prompts[0]).not.toContain('also check tests')
      expect(createSessionStore(dir).get('ext-chat', 'x').delivered).toContain('m2')
    })

    it('steers a built-in member through the same call', async () => {
      const steer = vi.spyOn(AgentLoop.prototype, 'steer').mockReturnValue({ outcome: 'injected' })
      let release, started
      const working = new Promise(resolve => { started = resolve })
      const { builtin, invoke, send } = setup()
      AgentLoop.prototype.run.mockImplementation(async function (messages, _a, _s, onChunk) {
        builtin.push(messages)
        onChunk({ type: 'text', text: 'before. ' })
        await new Promise(resolve => { release = resolve; started() })
        onChunk({ type: 'steer_applied', messageIds: ['m2'], messages: [{ id: 'm2', text: 'also this', attachments: [] }] })
        onChunk({ type: 'text', text: 'after' })
        return {}
      })
      const sent = send({ messages: [{ role: 'user', content: '@Bob plan', _messageId: 'm1' }], text: '@Bob plan' })
      await working
      const files = [{ type: 'text', name: 'a.txt', content: 'body' }]
      await expect(invoke('agent:steer', { chatId: 'ext-chat', agentId: 'b', messageId: 'm2', text: 'also this', attachments: files })).resolves.toEqual({ success: true, outcome: 'injected' })
      expect(steer).toHaveBeenCalledWith('also this', files, 'm2')
      release()
      await sent
    })

    it('steer without a running member fails', async () => {
      const { invoke } = setup()
      await expect(invoke('agent:steer', { chatId: 'ext-chat', agentId: 'x', messageId: 'm2', text: 'hi' })).resolves.toMatchObject({ success: false })
    })
  })

  it('refuses entry points without a chat window', async () => {
    await expect(agentIpc.buildExternalContext({ agent: agents[0], messages: [], userId: 'u', config })).rejects.toThrow('chat window')
  })

  const longHistory = () => Array.from({ length: 12 }, (_, i) => (
    { role: i % 2 ? 'assistant' : 'user', content: `message ${i}`, _messageId: `h${i}` }
  ))

  it.each([
    ['a lone', { isGroup: false, groupIds: ['x'] }],
    ['a group', {}],
  ])('extracts ClanKit memory from the chat of %s external member', async (_name, over) => {
    fakeRunners(say('hi'))
    agentIpc.lastExtractedMsgCount.clear()
    const { send } = setup()
    await send({ ...over, messages: longHistory() })
    expect(agentIpc.lastExtractedMsgCount.get('ext-chat')).toBe(12)
  })

  it('extracts nothing when the member has no memory access', async () => {
    fakeRunners(say('hi'))
    agentIpc.lastExtractedMsgCount.clear()
    const { send } = setup()
    agents[0].externalOptions = { sendMemory: false }
    try {
      await send({ isGroup: false, groupIds: ['x'], messages: longHistory() })
      expect(agentIpc.lastExtractedMsgCount.has('ext-chat')).toBe(false)
    } finally {
      delete agents[0].externalOptions
    }
  })

  it('tells an external member about the user, as a built-in agent is told', async () => {
    const runners = fakeRunners(say('hi'))
    const { send } = setup()
    agents.push({ id: 'me', type: 'user', isDefault: true, name: 'Sam', identityCard: 'Sam lives by the sea.' })
    agents[0].prompt = 'Definition'
    try {
      await send({ isGroup: false, groupIds: ['x'] })
      expect(runners[0].options.systemPrompt).toContain('## ABOUT THE USER')
      expect(runners[0].options.systemPrompt).toContain('Sam lives by the sea.')
      expect(runners[0].options.systemPrompt.indexOf('ABOUT THE USER')).toBeLessThan(runners[0].options.systemPrompt.indexOf('Definition'))
      agents[0].externalOptions = { sendMemory: false }
      await send({ isGroup: false, groupIds: ['x'] })
      expect(runners[1].options.systemPrompt).toContain('Definition')
      expect(runners[1].options.systemPrompt).not.toContain('ABOUT THE USER')
    } finally {
      agents.pop()
      delete agents[0].prompt
      delete agents[0].externalOptions
    }
  })

  it('gives an external member its own and the user memory and asks about unconfirmed facts', async () => {
    const runners = fakeRunners(say('hi'))
    const asked = []
    vi.spyOn(externalTurn.deps, 'loadMemory').mockImplementation(async request => { asked.push(request); return '## What I remember about myself\n- short answers' })
    agentIpc.pendingMemoryFacts.set('ext-chat', [{ section: 'Personal', entry: 'moved to Berlin', target: 'user' }])
    const { send } = setup()
    await send({ isGroup: false, groupIds: ['x'] }, { userAgentId: 'b' })
    expect(asked[0]).toMatchObject({ agentId: 'x', userAgentId: 'b' })
    expect(runners[0].prompts[0]).toContain('short answers')
    expect(runners[0].prompts[0]).toContain('moved to Berlin')
    expect(agentIpc.pendingMemoryFacts.has('ext-chat')).toBe(false)
  })

  it('runs an external member added to a running chat', async () => {
    const runners = fakeRunners(say('hi'))
    const { invoke } = setup()
    await invoke('agent:run-additional', {
      chatId: 'ext-chat', messages: longHistory(), agentIds: ['x'], groupIds: ['x', 'b'],
      targetChatMeta: { externalWorkingPath: dir }, enabledSkills: [],
    })
    await vi.waitFor(() => expect(runners[0]?.disposed).toBe(true))
    expect(runners[0].prompts).toHaveLength(1)
  })

  it('ignores legacy mode and provider settings when starting the tool', async () => {
    const runners = fakeRunners(say('hi'))
    const { send } = setup()
    await send({ isGroup: false, groupIds: ['x'] })
    expect(runners[0].options).toMatchObject({ backend: 'codex', providerId: null, model: null })
    expect(runners[0].options.mode).toBeUndefined()
  })
})
