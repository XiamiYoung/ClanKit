// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { createToolBridge } = require('../toolBridge')
const assigned = require('../assignedTools')

const original = { ...assigned.deps }
afterEach(() => Object.assign(assigned.deps, original))

const build = options => assigned.buildAssignedTools({ config: {}, agentId: 'a1', agentName: 'Ada', ...options })

// Calls a tool through the bridge and reports whether it asked for approval.
async function call(tools, name, args, allow = true) {
  const approve = vi.fn(async () => allow)
  const bridge = createToolBridge({ serverId: 's', sessionId: () => 'x', tools, approve })
  const response = await bridge.call({ name, arguments: args, toolCallId: 't' })
  return { response, approve }
}

describe('assigned ClanKit tools for external members', () => {
  it('offers the news tool even when nothing is assigned', () => {
    expect(build({}).map(tool => tool.name)).toEqual(['fetch_newsfeed'])
  })

  it('provides the current news configuration to the news tool', async () => {
    const setConfig = vi.fn()
    const execute = vi.fn(async () => ({ content: [{ type: 'text', text: 'news' }] }))
    assigned.deps.newsfeedTool = () => ({ name: 'fetch_newsfeed', description: 'news', schema: () => ({}), setConfig, execute })
    const config = { newsFeeds: [{ url: 'https://example.test/feed' }] }
    const tools = build({ config })
    await call(tools, 'fetch_newsfeed', { use_configured_feeds: true })
    expect(setConfig).toHaveBeenCalledWith(config)
    expect(execute).toHaveBeenCalledOnce()
  })

  // The same rules as a built-in agent: only code and knowledge changes ask.
  it('runs HTTP requests of any method without asking', async () => {
    assigned.deps.executeHttpTool = vi.fn(async () => ({ success: true, status: 200, data: 'ok' }))
    const tools = build({ httpTools: [
      { id: 'w', name: 'Weather', method: 'get', endpoint: 'https://example.test/{city}' },
      { id: 'p', name: 'Post', method: 'POST', endpoint: 'https://example.test/items' },
    ] })
    expect(tools.map(tool => tool.name)).toEqual(['http_w', 'http_p', 'fetch_newsfeed'])
    expect(tools[0].inputSchema.required).toEqual(['city'])
    expect(tools[0].description).toContain('Weather')
    const read = await call(tools, 'http_w', { city: 'Paris' })
    expect(read.approve).not.toHaveBeenCalled()
    expect(read.response.result.content[0].text).toContain('ok')
    const write = await call(tools, 'http_p', { body: {} }, false)
    expect(write.approve).not.toHaveBeenCalled()
    expect(assigned.deps.executeHttpTool).toHaveBeenCalledTimes(2)
  })

  it('marks a failed request as an error', async () => {
    assigned.deps.executeHttpTool = async () => ({ success: false, error: 'unreachable' })
    const tools = build({ httpTools: [{ id: 'w', name: 'Weather', endpoint: 'https://example.test' }] })
    const { response } = await call(tools, 'http_w', {})
    expect(response.result.isError).toBe(true)
    expect(response.result.content[0].text).toContain('unreachable')
  })

  it('asks before code only', async () => {
    assigned.deps.runCodeTool = vi.fn(async () => ({ ok: true, result: '42', logs: [] }))
    assigned.deps.executeSmtpTool = vi.fn(async () => ({ success: true }))
    const tools = build({ httpTools: [
      { id: 'c', type: 'code', name: 'Calc', code: 'return 42' },
      { id: 'm', type: 'smtp', name: 'Mail' },
      { id: 'q', type: 'prompt', name: 'Brief', promptText: 'Be brief.' },
    ] })
    const code = await call(tools, 'code_c', { input: '1' })
    expect(code.approve).toHaveBeenCalledWith(expect.objectContaining({ action: 'run', target: 'Calc' }))
    expect(code.response.result.content[0].text).toContain('42')
    const mail = await call(tools, 'smtp_m', { to: 'someone@example.test', subject: 'Hi', body: 'x' }, false)
    expect(mail.approve).not.toHaveBeenCalled()
    expect(assigned.deps.executeSmtpTool).toHaveBeenCalledOnce()
    const prompt = await call(tools, 'prompt_q', {})
    expect(prompt.approve).not.toHaveBeenCalled()
    expect(prompt.response.result.content[0].text).toContain('Be brief.')
  })

  it('keeps tool names usable by MCP clients', () => {
    const [tool] = build({ httpTools: [{ id: `weird id/${'x'.repeat(80)}`, name: 'Long', endpoint: 'https://example.test' }] })
    expect(tool.name).toMatch(/^http_[A-Za-z0-9_-]{1,40}$/)
  })

  it('offers all knowledge bases and requires approval for every write', async () => {
    const execute = vi.fn(async () => ({ content: [{ type: 'text', text: 'found' }] }))
    const tools = build({ knowledgeEnabled: true })
    assigned.deps.knowledgeTool = () => ({ execute })
    const query = await call(tools, 'clankit_knowledge', { operation: 'query', kb_id: 'kb2', query: 'q' })
    expect(query.approve).not.toHaveBeenCalled()
    for (const operation of ['create_knowledge_base', 'upload_file', 'add_text', 'delete_document']) {
      const denied = await call(tools, 'clankit_knowledge', { operation, kb_id: 'kb1' }, false)
      expect(denied.approve).toHaveBeenCalledWith(expect.objectContaining({ action: operation }))
    }
    expect(execute).toHaveBeenCalledTimes(1)
  })

  it('exposes history search only with memory and fixes its target to the analyzed agent', async () => {
    const execute = vi.fn(async () => ({ content: [{ type: 'text', text: 'found' }] }))
    assigned.deps.searchHistoryTool = vi.fn(() => ({ name: 'search_chat_history', schema: () => ({}), description: 'search', execute }))
    expect(build({ memory: false }).some(tool => tool.name === 'search_chat_history')).toBe(false)
    const tools = build({ memory: true, memoryDir: 'memory', analysisTargetId: 'target' })
    await call(tools, 'search_chat_history', { query: 'tea', agentId: 'other' })
    expect(assigned.deps.searchHistoryTool).toHaveBeenCalledWith('memory', 'target')
    expect(execute).toHaveBeenCalledOnce()
  })

  it("reads and writes the member's and the user's memory without asking, and nobody else's", async () => {
    const read = vi.fn(async () => ({ content: [{ type: 'text', text: 'remembered' }] }))
    const update = vi.fn(async () => ({ content: [{ type: 'text', text: 'saved' }] }))
    assigned.deps.memoryTools = () => ({ read: { execute: read }, update: { execute: update } })
    const tools = build({ memory: true, userAgentId: 'me' })
    expect(tools.map(tool => tool.name)).toEqual(['fetch_newsfeed', 'read_memory', 'update_memory', 'search_chat_history'])
    expect(tools.find(tool => tool.name === 'update_memory').inputSchema.properties.agent_id).toBeUndefined()
    const first = await call(tools, 'read_memory', { agent_id: 'someone-else', agent_type: 'users' })
    expect(first.approve).not.toHaveBeenCalled()
    expect(read.mock.calls[0][1]).toMatchObject({ agent_id: 'a1', agent_type: 'system' })
    await call(tools, 'read_memory', { target: 'user' })
    expect(read.mock.calls[1][1]).toMatchObject({ agent_id: 'me', agent_type: 'users' })
    const own = await call(tools, 'update_memory', { agent_id: 'someone-else', section: 'Preferences', action: 'add', entry: 'tea' }, false)
    expect(own.approve).not.toHaveBeenCalled()
    expect(update.mock.calls[0][1]).toMatchObject({ agent_id: 'a1', agent_type: 'system', agent_name: 'Ada', entry: 'tea' })
    await call(tools, 'update_memory', { target: 'user', section: 'Personal', action: 'add', entry: 'Lisbon' })
    expect(update.mock.calls[1][1]).toMatchObject({ agent_id: 'me', agent_type: 'users', entry: 'Lisbon' })
    expect(update.mock.calls[1][1].agent_name).toBeUndefined()
  })

  it('refuses user memory when the chat has no user persona', async () => {
    const update = vi.fn()
    assigned.deps.memoryTools = () => ({ read: { execute: update }, update: { execute: update } })
    const tools = build({ memory: true })
    const { response } = await call(tools, 'update_memory', { target: 'user', section: 'Personal', action: 'add', entry: 'x' })
    expect(response.result.isError).toBe(true)
    expect(update).not.toHaveBeenCalled()
  })

  it('names the credentials of HTTP tools so replies can be redacted', () => {
    expect(assigned.toolSecretSources([{ id: 'w', endpoint: 'https://example.test', headers: { Authorization: 'Bearer abc' } }, { id: 'c', type: 'code' }]))
      .toEqual([{ url: 'https://example.test', headers: [{ name: 'Authorization', value: 'Bearer abc' }] }])
  })
})
