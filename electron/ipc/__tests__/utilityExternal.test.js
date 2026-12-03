// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const modelTask = require('../../agent/modelTasks/claudeText')
const agent = require('../agent')
const { _buildUtilityModelCaller } = agent
const { ipcMain } = require('electron')
const ds = require('../../lib/dataStore')
afterEach(() => vi.restoreAllMocks())

it('routes a selected Claude Code provider instance to an isolated text task', async () => {
  const run = vi.spyOn(modelTask, 'runClaudeTextTask').mockResolvedValue('result')
  const config = { providers: [{ id: 'first', type: 'claude_code' }, { id: 'selected', type: 'claude_code', settings: { executablePath: 'chosen' } }], utilityModel: { provider: 'selected', model: 'haiku' } }
  await expect(_buildUtilityModelCaller(config, 'chat')({ system: 'system', prompt: 'question' })).resolves.toBe('result')
  expect(run).toHaveBeenCalledWith(expect.objectContaining({ model: 'haiku', config: expect.objectContaining({ providers: [config.providers[1], config.providers[0]] }) }))
})

it('runs a Codex utility model on Codex only', async () => {
  const claude = vi.spyOn(modelTask, 'runClaudeTextTask')
  const create = vi.spyOn(require('../../agent/modelTasks/toolTask'), 'createExternalToolTask').mockReturnValue({ run: async () => 'from codex', stop: () => {} })
  const config = { providers: [{ id: 'cx', type: 'codex' }, { id: 'api', type: 'custom', apiKey: 'key', baseURL: 'https://example.test' }], utilityModel: { provider: 'cx', model: 'model' } }
  await expect(_buildUtilityModelCaller(config, 'chat')({ system: 'system', prompt: 'question' })).resolves.toBe('from codex')
  expect(create.mock.calls[0][0]).toMatchObject({ backend: 'codex', model: 'model' })
  expect(claude).not.toHaveBeenCalled()
})

it('gives memory work on an external tool a long time limit', async () => {
  const run = vi.spyOn(modelTask, 'runClaudeTextTask').mockResolvedValue('[]')
  const config = { providers: [{ id: 'cc', type: 'claude_code' }], utilityModel: { provider: 'cc', model: 'haiku' } }
  await agent.runMemoryExtraction({ sender: { send: () => {}, isDestroyed: () => false } }, 'c',
    [{ role: 'user', content: 'I moved to Lisbon' }, { role: 'assistant', content: 'Noted' }], config, { systemAgentId: 's', userAgentId: 'u' }, null, 0)
  expect(run.mock.calls[0][0].timeoutMs).toBe(600000)
})

it('uses the selected Claude Code instance when enhancing a definition', async () => {
  const handlers = new Map()
  vi.spyOn(ipcMain, 'handle').mockImplementation((name, fn) => handlers.set(name, fn))
  agent.register()
  const run = vi.spyOn(modelTask, 'runClaudeTextTask').mockResolvedValue('A careful assistant')
  const config = { providers: [{ id: 'cc', type: 'claude_code' }], utilityModel: { provider: 'cc', model: 'haiku' } }
  const result = await handlers.get('agent:enhance-prompt')({}, { prompt: 'Improve this', config, language: 'en' })
  expect(result).toMatchObject({ success: true, text: 'A careful assistant' })
  expect(run).toHaveBeenCalledWith(expect.objectContaining({ model: 'haiku', prompt: 'Improve this' }))
})

it('streams Claude Code output to AI Doc inline editing', async () => {
  const handlers = new Map()
  vi.spyOn(ipcMain, 'handle').mockImplementation((name, fn) => handlers.set(name, fn))
  agent.register()
  const run = vi.spyOn(modelTask, 'runClaudeTextTask').mockImplementation(async ({ onText }) => { onText('edited'); return 'edited' })
  const sender = { send: vi.fn(), isDestroyed: () => false }
  const config = { providers: [{ id: 'cc', type: 'claude_code' }], utilityModel: { provider: 'cc', model: 'haiku' } }
  const result = await handlers.get('agent:edit-text')({ sender }, { requestId: 'r', selectedText: 'old', instruction: 'edit', config })
  expect(result).toEqual({ success: true })
  expect(sender.send).toHaveBeenCalledWith('agent:edit-chunk', { requestId: 'r', type: 'delta', text: 'edited' })
  expect(sender.send).toHaveBeenCalledWith('agent:edit-chunk', { requestId: 'r', type: 'done' })
  expect(run).toHaveBeenCalledWith(expect.objectContaining({ model: 'haiku', prompt: expect.stringContaining('old') }))
})

it('uses the selected Claude Code task model to identify addressed group members', async () => {
  const handlers = new Map()
  vi.spyOn(ipcMain, 'handle').mockImplementation((name, fn) => handlers.set(name, fn))
  agent.register()
  const run = vi.spyOn(modelTask, 'runClaudeTextTask').mockResolvedValue('["Alice"]')
  const config = { providers: [{ id: 'cc', type: 'claude_code' }], utilityModel: { provider: 'cc', model: 'haiku' } }
  const agents = [{ id: 'a', name: 'Alice' }, { id: 'b', name: 'Bob' }]
  const result = await handlers.get('agent:resolve-addressees')({}, { message: '@Alice answer @Bob', agents, config })
  expect(result.addresseeIds).toEqual(['a'])
  expect(run).toHaveBeenCalledOnce()
})

it('uses Claude Code to choose the audience of a group message', async () => {
  const handlers = new Map()
  vi.spyOn(ipcMain, 'handle').mockImplementation((name, fn) => handlers.set(name, fn))
  agent.register()
  const run = vi.spyOn(modelTask, 'runClaudeTextTask').mockResolvedValue('["Alice"]')
  const config = { providers: [{ id: 'cc', type: 'claude_code' }], utilityModel: { provider: 'cc', model: 'haiku' } }
  const agents = [{ id: 'a', name: 'Alice' }, { id: 'b', name: 'Bob' }]
  const result = await handlers.get('agent:route-group-audience')({}, { message: 'Alice, answer', agents, config })
  expect(result.audienceIds).toEqual(['a'])
  expect(run).toHaveBeenCalledOnce()
})

it('leaves the audience empty when routing fails so the caller can choose the last speaker', async () => {
  const handlers = new Map()
  vi.spyOn(ipcMain, 'handle').mockImplementation((name, fn) => handlers.set(name, fn))
  agent.register()
  vi.spyOn(modelTask, 'runClaudeTextTask').mockResolvedValue('[invalid]')
  const config = { providers: [{ id: 'cc', type: 'claude_code' }], utilityModel: { provider: 'cc', model: 'haiku' } }
  const agents = [{ id: 'a', name: 'Alice' }, { id: 'b', name: 'Bob' }]
  const route = handlers.get('agent:route-group-audience')
  expect((await route({}, { message: 'continue', agents, config })).audienceIds).toEqual([])
  expect((await route({}, { message: 'continue', agents, config: {} })).audienceIds).toEqual([])
})

it('asks the router to distinguish comparisons from requests for multiple participants', async () => {
  const handlers = new Map()
  vi.spyOn(ipcMain, 'handle').mockImplementation((name, fn) => handlers.set(name, fn))
  agent.register()
  const run = vi.spyOn(modelTask, 'runClaudeTextTask').mockResolvedValueOnce('["Alice"]').mockResolvedValueOnce('["Alice", "Bob"]')
  const config = { providers: [{ id: 'cc', type: 'claude_code' }], utilityModel: { provider: 'cc', model: 'haiku' } }
  const agents = [{ id: 'a', name: 'Alice' }, { id: 'b', name: 'Bob' }]
  const route = handlers.get('agent:route-group-audience')
  expect((await route({}, { message: 'What are some books on the subject?', agents, config })).audienceIds).toEqual(['a'])
  expect((await route({}, { message: '大家分别回答这个问题', agents, config })).audienceIds).toEqual(['a', 'b'])
  expect(run.mock.calls[0][0].system).toContain('Comparing things or asking for several examples does not itself request multiple participants')
})

it('uses Claude Code for group task dispatch', async () => {
  const handlers = new Map()
  vi.spyOn(ipcMain, 'handle').mockImplementation((name, fn) => handlers.set(name, fn))
  agent.register()
  const run = vi.spyOn(modelTask, 'runClaudeTextTask').mockResolvedValue('{"executionMode":"concurrent","dispatched":[{"agentName":"Alice","assignedTask":"Draft","dependsOn":[]}]}')
  const config = { providers: [{ id: 'cc', type: 'claude_code' }], utilityModel: { provider: 'cc', model: 'haiku' } }
  const agents = [{ id: 'a', name: 'Alice' }, { id: 'b', name: 'Bob' }]
  const result = await handlers.get('agent:dispatch-group-tasks')({}, { message: 'Alice drafts', agents, config })
  expect(result.dispatched).toEqual([expect.objectContaining({ agentId: 'a', assignedTask: 'Draft' })])
  expect(run).toHaveBeenCalledOnce()
})

it('uses the selected Claude Code provider for chat titles', async () => {
  const handlers = new Map()
  vi.spyOn(ipcMain, 'handle').mockImplementation((name, fn) => handlers.set(name, fn))
  agent.register()
  vi.spyOn(ds, 'paths').mockReturnValue({ CONFIG_FILE: 'config' })
  vi.spyOn(ds, 'readJSON').mockReturnValue({ providers: [{ id: 'cc', type: 'claude_code' }], utilityModel: { provider: 'cc', model: 'haiku' } })
  const run = vi.spyOn(modelTask, 'runClaudeTextTask').mockResolvedValue('{"clear":true,"title":"Project planning"}')
  const result = await handlers.get('agent:suggest-chat-title')({}, { chatId: 'c', messages: [{ role: 'user', content: 'Plan a project' }] })
  expect(result).toMatchObject({ success: true, clear: true, title: 'Project planning' })
  expect(run).toHaveBeenCalledOnce()
})

it('generates a greeting for an external member with the configured utility task', async () => {
  const handlers = new Map()
  vi.spyOn(ipcMain, 'handle').mockImplementation((name, fn) => handlers.set(name, fn))
  agent.register()
  vi.spyOn(ds, 'paths').mockReturnValue({ CONFIG_FILE: 'config' })
  vi.spyOn(ds, 'readJSON').mockReturnValue({ providers: [{ id: 'cc', type: 'claude_code' }], utilityModel: { provider: 'cc', model: 'haiku' } })
  vi.spyOn(ds, 'readAgentsCompat').mockReturnValue({ agents: { items: [{ id: 'a', type: 'system', name: 'Alice', providerId: 'cc', prompt: 'Be kind' }] } })
  const run = vi.spyOn(modelTask, 'runClaudeTextTask').mockImplementation(async ({ onText }) => { onText('Hello'); return 'Hello' })
  const sender = { send: vi.fn(), isDestroyed: () => false }
  const result = await handlers.get('agent:generate-greeting')({ sender }, { chatId: 'c', agentId: 'a', language: 'en' })
  expect(result).toMatchObject({ success: true })
  expect(sender.send).toHaveBeenCalledWith('agent:greet-chunk', { chatId: 'c', type: 'delta', text: 'Hello' })
  expect(run).toHaveBeenCalledOnce()
})
