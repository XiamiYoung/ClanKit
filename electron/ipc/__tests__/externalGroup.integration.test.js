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
    expect(createSessionStore(dir).get('ext-chat', 'x')).toBeNull()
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
    createSessionStore(dir).set('ext-chat', 'x', { backend: 'codex', sessionId: 'old', cwd: dir, delivered: ['m1'] })
    const runners = fakeRunners(say('hello again'), { resumed: false })
    const { chunks, send } = setup()
    await send()
    expect(chunks.filter(chunk => chunk.type === 'text')[0].text).toContain('new one was started')
    expect(runners[0].prompts[0]).toContain('plan this')
  })

  it('changing the provider starts a new session', async () => {
    createSessionStore(dir).set('ext-chat', 'x', { backend: 'codex', sessionId: 'old', cwd: dir, providerId: 'other', model: null, delivered: ['m1'] })
    const runners = fakeRunners(say('fresh'))
    const { send } = setup()
    await send()
    expect(runners[0].options.sessionId).toBeNull()
    expect(runners[0].prompts[0]).toContain('plan this')
  })

  describe('steering', () => {
    function steerable() {
      let started
      const working = new Promise(resolve => { started = resolve })
      const runners = fakeRunners(runner => {
        if (runners.length > 1) { runner.options.onChunk({ type: 'text', text: 'done' }); return }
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
      const { builtin, send, invoke } = setup({ builtinReply: () => 'seen @Cody' })
      const sent = send()
      await working
      await expect(invoke('agent:steer', { chatId: 'ext-chat', agentId: 'x', messageId: 'm2', text: 'also check tests' })).resolves.toEqual({ success: true, outcome: 'injected' })
      runners[0].release()
      await sent
      expect(runners[0].steers).toEqual(['also check tests'])
      expect(JSON.stringify(builtin[0])).toContain('also check tests')
      expect(runners[1].prompts[0]).toContain('seen @Cody')
      expect(runners[1].prompts[0]).not.toContain('also check tests')
      expect(createSessionStore(dir).get('ext-chat', 'x').delivered).toContain('m2')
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

  it('keeps no ClanKit memory for a lone external member', async () => {
    fakeRunners(say('hi'))
    agentIpc.lastExtractedMsgCount.clear()
    const { send } = setup()
    await send({ isGroup: false, groupIds: ['x'], messages: longHistory() })
    expect(agentIpc.lastExtractedMsgCount.has('ext-chat')).toBe(false)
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

  it('starts the tool with what the provider settings say', async () => {
    const runners = fakeRunners(say('hi'))
    const { send } = setup()
    await send({ isGroup: false, groupIds: ['x'] })
    expect(runners[0].options).toMatchObject({ backend: 'codex', mode: 'read-only', providerId: 'test', model: null })
  })
})
