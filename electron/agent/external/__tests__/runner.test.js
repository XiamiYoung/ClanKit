// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import fs from 'node:fs'
const require = createRequire(import.meta.url)
const { createAcpClient } = require('../acpClient')
const external = require('../index')
const runnerModule = require('../runner')
const nativeSources = require('../nativeSources')

const fake = path.join(__dirname, 'fakeAcpAgent.js')
const spec = behaviour => ({ command: process.execPath, args: [fake], env: { ...process.env, FAKE_ACP: JSON.stringify(behaviour) } })

function make(behaviour = {}, options = {}) {
  vi.spyOn(runnerModule.deps, 'launchSpec').mockImplementation(() => spec(behaviour))
  const chunks = []
  const waiters = []
  const runner = external.createExternalRunner({
    backend: 'codex', cwd: os.tmpdir(), config: {}, sessionPersistence: 'persistent', ...options,
    onChunk: chunk => { chunks.push(chunk); waiters.splice(0).forEach(wake => wake()) },
  })
  const until = async predicate => { while (!chunks.some(predicate)) await new Promise(resolve => waiters.push(resolve)) }
  const text = () => chunks.filter(chunk => chunk.type === 'text').map(chunk => chunk.text).join('')
  return { runner, chunks, until, text }
}

afterEach(async () => {
  await external.disposeAll()
  vi.restoreAllMocks()
})

describe('ACP client', () => {
  it('resolves requests and rejects pending ones when the process exits', async () => {
    const client = createAcpClient(spec({ exit: true }))
    await expect(client.request('initialize', {})).resolves.toMatchObject({ protocolVersion: 1 })
    await expect(client.request('session/prompt', {})).rejects.toMatchObject({ code: 'adapter_crashed' })
    await expect(client.request('initialize', {})).rejects.toMatchObject({ code: 'adapter_crashed' })
    await client.kill()
  })

  it('keeps the missing module name when an adapter prints a long stack trace', async () => {
    const script = `process.stderr.write("Error: Cannot find package '@anthropic-ai/claude-agent-sdk'\\n" + 'stack line\\n'.repeat(80)); process.exit(1)`
    const client = createAcpClient({ command: process.execPath, args: ['-e', script] })
    await expect(client.request('initialize', {})).rejects.toThrow("Cannot find package '@anthropic-ai/claude-agent-sdk'")
  })

  it('reports a program that cannot be started', async () => {
    const client = createAcpClient({ command: path.join(os.tmpdir(), 'no-such-program.exe'), args: [] })
    await expect(client.request('initialize', {})).rejects.toMatchObject({ code: 'adapter_crashed' })
  })
})

describe('external runner', () => {
  it.each(['codex', 'claude-code'])('forwards %s completed compactions and identifies replay', async backend => {
    const onCompaction = vi.fn()
    const complete = id => ({ sessionUpdate: 'compaction_update', compactionId: id, status: 'completed' })
    const { runner, text } = make({ loadUpdates: [complete('old')], updates: [
      { sessionUpdate: 'compaction_update', compactionId: 'new', status: 'in_progress' },
      complete('new'),
      { sessionUpdate: 'compaction_update', compactionId: 'failed', status: 'failed' },
    ] }, { backend, sessionId: 'existing', onCompaction })
    await runner.open()
    expect(onCompaction).toHaveBeenCalledWith({ compactionId: 'old', replay: true })
    await runner.prompt('hi')
    expect(onCompaction).toHaveBeenCalledTimes(2)
    expect(onCompaction).toHaveBeenLastCalledWith({ compactionId: 'new', replay: false })
  })
  it('advertises structured compaction support', async () => {
    const { runner, text } = make({ echoLog: true })
    await runner.open()
    await runner.prompt('hi')
    const initialize = JSON.parse(text()).find(([method]) => method === 'initialize')
    expect(initialize[1].clientCapabilities.session.compaction).toEqual({})
  })
  it('releases a Codex session before stopping its adapter', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clankit-close-'))
    const marker = path.join(dir, 'closed')
    try {
      const { runner } = make({ closeMarker: marker })
      await runner.open()
      await runner.dispose()
      expect(fs.readFileSync(marker, 'utf8')).toBe('new-session')
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
  it.each(['codex', 'claude-code'])('forwards %s retry warnings to the chat', async backend => {
    const update = { sessionUpdate: 'session_info_update', _meta: { jetbrains: { air: { sessionFailure: { severity: 'warning', title: 'Retrying', details: 'Service busy' } } } } }
    const { runner, chunks } = make({ updates: [update] }, { backend })
    try {
      await runner.open()
      await runner.prompt('hello')
      expect(chunks).toContainEqual({ type: 'external_status', title: 'Retrying', details: 'Service busy' })
    } finally { await runner.dispose() }
  })
  it.each([
    ['codex', { inputTokens: 60, cachedReadTokens: 40, outputTokens: 12 }, 60, 40],
    ['claude-code', { inputTokens: 60, cachedReadTokens: 40, cachedWriteTokens: 5, outputTokens: 12 }, 60, 40],
  ])('reports context and per-turn token usage for %s', async (backend, usage, input, cache) => {
    const { runner, chunks } = make({ updates: [{ sessionUpdate: 'usage_update', used: 120, size: 1000 }], usage }, { backend })
    await runner.open()
    await runner.prompt('hi', [])
    expect(chunks.filter(chunk => chunk.type === 'context_update').at(-1)?.metrics).toMatchObject({
      inputTokens: input, cacheReadInputTokens: cache, outputTokens: 12,
      effectiveInputTokens: 120, maxTokens: 1000, percentage: 12,
    })
  })

  it('estimates a complete Codex round using its reported model and exact API rates', async () => {
    const { runner, chunks } = make({ usage: { inputTokens: 100, outputTokens: 20, cachedReadTokens: 50, cachedWriteTokens: 0 }, quota: { model_usage: [{ model: 'gpt-4o' }] } })
    await runner.open()
    await runner.prompt('hi', [])
    expect(chunks.filter(chunk => chunk.type === 'context_update').at(-1).metrics.roundCostUsd).toBeCloseTo(0.0005125)
  })
  describe('Codex rounds whose total passes a long-context price threshold', () => {
    const round = async used => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clankit-tier-'))
      fs.writeFileSync(path.join(dir, 'litellm-models.json'), JSON.stringify({ 'gpt-tiered': { litellm_provider: 'openai', input_cost_per_token: 0.001, output_cost_per_token: 0.002, cache_read_input_token_cost: 0.0001, input_cost_per_token_above_100k_tokens: 0.002, output_cost_per_token_above_100k_tokens: 0.003, cache_read_input_token_cost_above_100k_tokens: 0.0002 } }))
      const updates = used.map(value => ({ sessionUpdate: 'usage_update', used: value, size: 500000 }))
      const { runner, chunks } = make({ updates, usage: { inputTokens: 1000, outputTokens: 100, cachedReadTokens: 250000, cachedWriteTokens: 0 }, quota: { model_usage: [{ model: 'gpt-tiered' }] } }, { config: { dataPath: dir } })
      try {
        await runner.open()
        await runner.prompt('hi', [])
        return chunks.filter(chunk => chunk.type === 'context_update').at(-1).metrics.roundCostUsd
      } finally {
        await runner.dispose()
        fs.rmSync(dir, { recursive: true, force: true })
      }
    }
    it('uses base rates when every request stayed below it', async () => {
      expect(await round([80000, 90000, 81100])).toBeCloseTo(1 + 0.2 + 25)
    })
    it('uses long-context rates when every request was above it', async () => {
      expect(await round([120000, 131100])).toBeCloseTo(2 + 0.3 + 50)
    })
    it('stays unknown when requests fell on both sides or none were reported', async () => {
      expect(await round([90000, 140000])).toBeNull()
      expect(await round([])).toBeNull()
    })
  })
  it('does not estimate a Codex round with an unreported model', async () => {
    const { runner, chunks } = make({ usage: { inputTokens: 100, outputTokens: 20, cachedReadTokens: 50, cachedWriteTokens: 0 } })
    await runner.open()
    await runner.prompt('hi', [])
    expect(chunks.filter(chunk => chunk.type === 'context_update').at(-1).metrics.roundCostUsd).toBeNull()
  })
  it('forwards the Claude-reported per-prompt USD estimate', async () => {
    const { runner, chunks } = make({ updates: [{ sessionUpdate: 'usage_update', used: 120, size: 1000, cost: { amount: 0.0123, currency: 'USD' } }], usage: { inputTokens: 60, outputTokens: 12, cachedReadTokens: 40, cachedWriteTokens: 5 } }, { backend: 'claude-code' })
    await runner.open()
    await runner.prompt('hi', [])
    expect(chunks.filter(chunk => chunk.type === 'context_update').at(-1).metrics.roundCostUsd).toBe(0.0123)
  })
  it('reports context occupancy without inventing unavailable output usage', async () => {
    const { runner, chunks } = make({ updates: [{ sessionUpdate: 'usage_update', used: 90, size: 1000 }] })
    await runner.open()
    await runner.prompt('hi', [])
    const metrics = chunks.filter(chunk => chunk.type === 'context_update').at(-1)?.metrics
    expect(metrics).toMatchObject({ effectiveInputTokens: 90, maxTokens: 1000 })
    expect(metrics.outputTokens).toBeUndefined()
  })
  it('isolates native configuration for a restricted tool task', async () => {
    const tool = { name: 'aidoc_wiki', inputSchema: { type: 'object' }, execute: vi.fn() }
    const { runner, text } = make({ echoLog: true, bridge: true }, { backend: 'claude-code', restrictedTask: true, bridgeTools: [tool] })
    await runner.open()
    await runner.prompt('hi', [])
    const session = JSON.parse(text()).find(([method]) => method === 'session/new')[1]
    expect(session._meta.claudeCode.options).toMatchObject({ tools: [], settingSources: [], strictMcpConfig: true, skills: [], plugins: [], disableAllHooks: true, persistSession: false, allowedTools: ['mcp__clankit__aidoc_wiki'] })
  })
  it('runs a restricted Codex task read-only with native sources off', async () => {
    vi.spyOn(nativeSources.deps, 'codexServers').mockResolvedValue([])
    const { runner, text } = make({ echoLog: true, mcpList: 'No MCP servers are configured.' }, { restrictedTask: true })
    await runner.open()
    await runner.prompt('hi', [])
    const log = JSON.parse(text())
    expect(log.find(([method]) => method === 'session/set_config_option')[1]).toMatchObject({ configId: 'mode', value: 'read-only' })
    expect(log.find(([method]) => method === 'session/new')[1]._meta).toBeUndefined()
  })
  it.each([
    ['its own tool', { server: 'clankit_tools', tool: 'wiki_note' }, '"optionId":"allow_once"'],
    ['another server', { server: 'other', tool: 'wiki_note' }, '"outcome":"cancelled"'],
    ['an unlisted tool', { server: 'clankit_tools', tool: 'other' }, '"outcome":"cancelled"'],
  ])('answers a restricted Codex task asking to use %s', async (_name, taskApproval, expected) => {
    vi.spyOn(nativeSources.deps, 'codexServers').mockResolvedValue([])
    const tool = { name: 'wiki_note', inputSchema: { type: 'object' }, execute: vi.fn() }
    const { runner, text, chunks } = make({ stdioBridge: true, taskApproval, mcpList: 'No MCP servers are configured.' }, { restrictedTask: true, bridgeTools: [tool] })
    await runner.open()
    await runner.prompt('hi', [])
    expect(text()).toContain(expected)
    expect(chunks.some(chunk => chunk.type === 'permission_request')).toBe(false)
  })
  it('fails closed if a Codex adapter cannot confirm ephemeral transport', async () => {
    const { runner } = make({}, { sessionPersistence: 'ephemeral' })
    vi.mocked(runnerModule.deps.launchSpec).mockImplementation(() => {
      const launch = spec({})
      launch.env.CODEX_PATH = process.execPath
      return launch
    })
    await expect(runner.open()).rejects.toMatchObject({ code: 'ephemeral_unsupported' })
  })
  it('requests an unpersisted Claude session for discovery while keeping native skills', async () => {
    const { runner, text } = make({ echoLog: true }, { backend: 'claude-code', discovery: true, sessionPersistence: 'ephemeral' })
    await runner.open()
    await runner.prompt('hi', [])
    const call = JSON.parse(text()).find(([method]) => method === 'session/new')
    expect(call[1]._meta.claudeCode.options).toEqual({ persistSession: false })
  })
  it('rejects attempts to resume an ephemeral session', async () => {
    const { runner } = make({}, { backend: 'claude-code', sessionPersistence: 'ephemeral', sessionId: 'old' })
    await expect(runner.open()).rejects.toMatchObject({ code: 'task_unsupported' })
  })
  it('disables native MCP only for the selected Claude Code session', async () => {
    const { runner, text } = make({ echoLog: true }, { backend: 'claude-code', nativeMcp: false })
    await runner.open()
    await runner.prompt('hi', [])
    const call = JSON.parse(text()).find(([method]) => method === 'session/new')
    expect(call[1]._meta.claudeCode.options.strictMcpConfig).toBe(true)
  })
  const disabledList = '**MCP servers:** 2 (1 connected, 1 disabled)\n\n**Connected**\n- `clankit_assigned`\n\n**Disabled:** `local`'
  const stubServers = () => vi.spyOn(nativeSources.deps, 'codexServers').mockResolvedValue([{ name: 'local', transport: { type: 'stdio', command: 'node', args: [] } }])

  it('disables native MCP for one Codex session and confirms it took effect', async () => {
    stubServers()
    const mcpServers = [{ name: 'clankit_assigned', command: 'node', args: [], env: [] }]
    const { runner, text } = make({ mcpList: disabledList, echoConfig: true }, { nativeMcp: false, mcpServers })
    await runner.open()
    expect(text()).toBe('')
    await runner.prompt('hi', [])
    expect(JSON.parse(text())).toEqual({ features: { apps: false }, mcp_servers: { local: { command: 'node', args: [], enabled: false } } })
  })
  it('stops when a native Codex server stays on', async () => {
    stubServers()
    const { runner } = make({ mcpList: '**MCP servers:** 1 (1 connected)\n\n**Connected**\n- `plugin_server`' }, { nativeMcp: false })
    await expect(runner.open()).rejects.toMatchObject({ code: 'native_mcp_unsupported' })
  })
  it('disables native Codex skills without checking MCP', async () => {
    const { runner, text } = make({ echoConfig: true }, { nativeSkills: false })
    await runner.open()
    await runner.prompt('hi', [])
    expect(JSON.parse(text())).toEqual({ skills: { include_instructions: false, bundled: { enabled: false } } })
  })
  it('disables the native skill tool for a Claude Code session', async () => {
    const { runner, text } = make({ echoLog: true }, { backend: 'claude-code', nativeSkills: false })
    await runner.open()
    await runner.prompt('hi', [])
    const call = JSON.parse(text()).find(([method]) => method === 'session/new')
    expect(call[1]._meta.claudeCode.options).toEqual({ disallowedTools: ['Skill'] })
  })
  it('returns the reply of a local command without showing it', async () => {
    const { runner, chunks } = make({ mcpList: 'No MCP servers are configured.' })
    await runner.open()
    await expect(runner.listing('/mcp')).resolves.toBe('No MCP servers are configured.')
    expect(chunks).toEqual([])
  })
  it('hands over the commands the tool announces during discovery', async () => {
    const onCommands = vi.fn()
    const { runner } = make({ commands: [{ name: 'review' }] }, { backend: 'claude-code', discovery: true, onCommands })
    await runner.open()
    await vi.waitFor(() => expect(onCommands).toHaveBeenCalledWith([{ name: 'review' }]))
  })
  it('passes assigned MCP server settings to the external session', async () => {
    const mcpServers = [{ name: 'clankit_assigned', command: 'node', args: ['server.js'], env: [] }]
    const { runner, text } = make({ echoLog: true }, { mcpServers })
    await runner.open()
    await runner.prompt('hi', [])
    const call = JSON.parse(text()).find(([method]) => method === 'session/new')
    expect(call[1].mcpServers).toEqual(mcpServers)
  })
  it('redacts assigned MCP credentials from streamed updates', async () => {
    const mcpServers = [{ name: 'clankit_assigned', command: 'node', args: [], env: [{ name: 'TOKEN', value: 'private-token' }] }]
    const updates = [{ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'value private-token' } }]
    const { runner, text } = make({ updates }, { mcpServers })
    await runner.open()
    await runner.prompt('hi', [])
    expect(text()).not.toContain('private-token')
    expect(text()).toContain('[redacted]')
  })
  it('redacts MCP credentials that span multiple text chunks', async () => {
    const mcpServers = [{ name: 'clankit_assigned', command: 'node', args: [], env: [{ name: 'TOKEN', value: 'private-token' }] }]
    const updates = ['value pri', 'vate-', 'token done'].map(text => ({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } }))
    const { runner, text } = make({ updates }, { mcpServers })
    await runner.open()
    await runner.prompt('hi', [])
    expect(text()).not.toContain('private-token')
    expect(text()).toContain('[redacted]')
  })
  it('preserves chunk protocol types when an MCP credential equals a protocol value', async () => {
    const mcpServers = [{ name: 'clankit_assigned', command: 'node', args: [], env: [{ name: 'TOKEN', value: 'text' }] }]
    const { runner, chunks } = make({}, { mcpServers })
    await runner.open()
    await runner.prompt('hi', [])
    expect(chunks.some(chunk => chunk.type === 'text')).toBe(true)
  })
  it('serves assigned MCP tools over the agent connection', async () => {
    const tool = { name: 'manage_mcp', description: 'Manage', inputSchema: { type: 'object' }, execute: vi.fn() }
    const { runner, text } = make({ bridge: true }, { backend: 'claude-code', bridgeTools: [tool] })
    await runner.open()
    await runner.prompt('hi', [])
    expect(text()).toContain('manage_mcp')
    expect(tool.execute).not.toHaveBeenCalled()
  })
  it('reports a bridge startup failure instead of silently continuing', async () => {
    const tool = { name: 'manage_mcp', inputSchema: { type: 'object' }, execute: vi.fn() }
    const { runner } = make({ bridge: true, bridgeStartupFails: true }, { backend: 'claude-code', bridgeTools: [tool] })
    await expect(runner.open()).rejects.toMatchObject({ code: 'bridge_failed' })
  })
  it('requires approval for MCP writes and never includes secrets in the approval', async () => {
    const tool = { name: 'manage_mcp', inputSchema: { type: 'object' }, execute: vi.fn().mockResolvedValue({ content: [{ type: 'text', text: 'done' }] }) }
    const { runner, chunks, until } = make({ bridge: true, bridgeCall: true }, { backend: 'claude-code', bridgeTools: [tool] })
    await runner.open()
    const pending = runner.prompt('hi', [])
    await until(chunk => chunk.type === 'permission_request')
    const permission = chunks.find(chunk => chunk.type === 'permission_request')
    expect(JSON.stringify(permission)).not.toContain('private')
    expect(tool.execute).not.toHaveBeenCalled()
    runner.resolvePermission(permission.blockId, 'allow')
    await pending
    expect(tool.execute).toHaveBeenCalledOnce()
  })
  it('honors the chat permission mode for bridge writes', async () => {
    const tool = { name: 'manage_mcp', inputSchema: { type: 'object' }, execute: vi.fn().mockResolvedValue({ content: [] }) }
    const { runner, chunks } = make({ bridge: true, bridgeCall: true }, { backend: 'claude-code', bridgeTools: [tool], bridgePermission: { chatMode: 'all_permissions' } })
    await runner.open()
    await runner.prompt('hi', [])
    expect(chunks.some(chunk => chunk.type === 'permission_request')).toBe(false)
    expect(tool.execute).toHaveBeenCalledOnce()
  })
  it('cancels a pending bridge approval without executing the tool', async () => {
    const tool = { name: 'manage_mcp', inputSchema: { type: 'object' }, execute: vi.fn() }
    const { runner, until } = make({ bridge: true, bridgeCall: true }, { backend: 'claude-code', bridgeTools: [tool] })
    await runner.open()
    const pending = runner.prompt('hi', [])
    await until(chunk => chunk.type === 'permission_request')
    runner.stop()
    await pending
    expect(tool.execute).not.toHaveBeenCalled()
  })
  it('honors adapter cancellation while bridge approval is pending', async () => {
    const tool = { name: 'manage_mcp', inputSchema: { type: 'object' }, execute: vi.fn() }
    const { runner, until, chunks } = make({ bridge: true, bridgeCall: true, bridgeCancel: true }, { backend: 'claude-code', bridgeTools: [tool] })
    await runner.open()
    const pending = runner.prompt('hi', [])
    await until(chunk => chunk.type === 'permission_request')
    await pending
    const permission = chunks.find(chunk => chunk.type === 'permission_request')
    expect(runner.isAwaitingPermission(permission.blockId)).toBe(false)
    expect(tool.execute).not.toHaveBeenCalled()
  })
  it('passes the member definition to ACP when opening a session', async () => {
    const { runner, text } = make({ echoLog: true }, { systemPrompt: 'Member definition' })
    await runner.open()
    await runner.prompt('hi', [])
    const call = JSON.parse(text()).find(([method]) => method === 'session/new')
    expect(call[1].systemPrompt).toEqual({ mode: 'append', content: [{ type: 'text', text: 'Member definition' }] })
  })
  it('maps message chunks to text', async () => {
    const { runner, text } = make()
    await expect(runner.open()).resolves.toEqual({ sessionId: 'new-session', resumed: false })
    await expect(runner.prompt('hi', [])).resolves.toEqual({ stopReason: 'end_turn' })
    expect(text()).toBe('hello')
  })

  it('replayed history is not forwarded', async () => {
    const { runner, text } = make({}, { sessionId: 'old' })
    await expect(runner.open()).resolves.toEqual({ sessionId: 'old', resumed: true })
    await runner.prompt('hi', [])
    expect(text()).toBe('hello')
  })

  it('falls back to a new session when load fails', async () => {
    const { runner } = make({ loadFails: true }, { sessionId: 'gone' })
    await expect(runner.open()).resolves.toEqual({ sessionId: 'new-session', resumed: false, resumeError: 'Session not found' })
  })

  it('does not create a new session when resume is required', async () => {
    const { runner } = make({ loadFails: true }, { sessionId: 'gone', requireResume: true })
    await expect(runner.open()).rejects.toBeTruthy()
    const missing = make({}, { requireResume: true }).runner
    await expect(missing.open()).rejects.toMatchObject({ code: 'no_session' })
  })

  it('starts nothing in place of a session another program holds', async () => {
    const { runner } = make({ loadInUse: true }, { sessionId: 'old' })
    await expect(runner.open()).rejects.toMatchObject({ code: 'session_in_use', message: expect.stringContaining('active writer') })
  })

  it('runs a Codex chat with the permissions of the user\'s Codex configuration', async () => {
    const read = vi.spyOn(runnerModule.deps, 'codexMode').mockResolvedValue('agent-full-access')
    const { runner, text } = make({ echoLog: true }, { followNativeMode: true })
    await runner.open()
    await runner.prompt('hi', [])
    expect(JSON.parse(text()).find(([method]) => method === 'session/set_config_option')[1]).toMatchObject({ configId: 'mode', value: 'agent-full-access' })
    expect(read).toHaveBeenCalledOnce()
  })

  it.each([
    ['a restricted task', { followNativeMode: true, restrictedTask: true }],
    ['a probe', {}],
  ])('does not read the Codex permissions for %s', async (_name, options) => {
    vi.spyOn(nativeSources.deps, 'codexServers').mockResolvedValue([])
    const read = vi.spyOn(runnerModule.deps, 'codexMode').mockResolvedValue('agent-full-access')
    const { runner } = make({ mcpList: 'No MCP servers are configured.' }, options)
    await runner.open()
    expect(read).not.toHaveBeenCalled()
  })

  it('sets mode and model on the session', async () => {
    const { runner, text } = make({ echoLog: true }, { mode: 'agent', model: 'small' })
    await runner.open()
    await runner.prompt('hi', [])
    const calls = JSON.parse(text()).filter(([method]) => method === 'session/set_config_option').map(([, p]) => [p.configId, p.value])
    expect(calls).toEqual([['mode', 'agent'], ['model', 'small']])
  })

  it.each([['codex', 'reasoning_effort'], ['claude-code', 'effort']])('sets the thinking effort of %s after the model it belongs to', async (backend, effortId) => {
    const { runner, text } = make({ echoLog: true, efforts: ['low', 'high'], effortId }, { backend, model: 'small', effort: 'high' })
    await runner.open()
    await runner.prompt('hi', [])
    const calls = JSON.parse(text()).filter(([method]) => method === 'session/set_config_option').map(([, p]) => [p.configId, p.value])
    expect(calls).toEqual([['model', 'small'], [effortId, 'high']])
  })

  it('refuses a thinking effort the selected model does not offer', async () => {
    const { runner } = make({ efforts: ['low'], effortId: 'reasoning_effort' }, { model: 'small', effort: 'ultra' })
    await expect(runner.open()).rejects.toMatchObject({ code: 'mode_failed', message: expect.stringContaining('ultra') })
  })

  it('lists the thinking levels of each model', () => {
    const listed = runnerModule.optionList([{ id: 'model', options: [
      { value: 'big', name: 'Big', _meta: { jetbrains: { air: { reasoningEfforts: { values: ['low', 'max'], recommended: 'low' } } } } },
      { value: 'tiny', name: 'Tiny' },
    ] }], 'model')
    expect(listed).toEqual([{ id: 'big', name: 'Big', efforts: ['low', 'max'] }, { id: 'tiny', name: 'Tiny' }])
  })

  const defaults = { model: 'mid', effort: 'high', models: { mid: ['low', 'high'], small: ['low', 'medium'], big: ['medium', 'high'], tiny: [] }, afterSwitch: { small: 'medium', big: 'default', tiny: null } }
  const described = async backend => {
    const { runner, text } = make({ defaults, echoLog: true }, { backend })
    await runner.open()
    const models = await runner.describeModels()
    return { runner, text, models: Object.fromEntries(models.map(model => [model.id, [!!model.toolDefault, model.defaultEffort ?? null]])) }
  }

  it('says which model Codex uses by default, and the level each model would get', async () => {
    // Codex keeps the configured level on a model that has it, and takes the model's own otherwise.
    expect((await described('codex')).models).toEqual({ mid: [true, 'high'], small: [false, 'low'], big: [false, 'high'], tiny: [false, null] })
  })

  it('asks Claude Code for the level of each model, which it keeps per model', async () => {
    expect((await described('claude-code')).models).toEqual({ mid: [true, 'high'], small: [false, 'medium'], big: [false, 'medium'], tiny: [false, null] })
  })

  it.each([['small', 'medium'], ['default', 'high']])('leaves out the Claude Code entry that repeats another model, when the tool would use %s', async (model, level) => {
    const claude = { model, effort: level, models: { default: ['low', 'high'], mid: ['low', 'high'], small: ['low', 'medium'] }, descriptions: { default: 'MID' }, afterSwitch: { mid: 'low', small: 'medium', default: 'high' } }
    const { runner } = make({ defaults: claude }, { backend: 'claude-code' })
    await runner.open()
    const models = await runner.describeModels()
    expect(models.map(entry => entry.id)).toEqual(['mid', 'small'])
    // Where the recommended entry is the one in use, the model it names stands for it.
    expect(models.filter(entry => entry.toolDefault).map(entry => [entry.id, entry.defaultEffort])).toEqual([[model === 'default' ? 'mid' : 'small', level]])
  })

  it('mode set failure has code mode_failed', async () => {
    const { runner } = make({}, { mode: 'bad' })
    await expect(runner.open()).rejects.toMatchObject({ code: 'mode_failed' })
  })

  it('reports a missing sign-in', async () => {
    const { runner } = make({ authRequired: true })
    await runner.open()
    await expect(runner.prompt('hi', [])).rejects.toMatchObject({ code: 'not_signed_in' })
  })

  it('reports a crashed adapter', async () => {
    const { runner } = make({ exit: true })
    await runner.open()
    await expect(runner.prompt('hi', [])).rejects.toMatchObject({ code: 'adapter_crashed' })
  })

  it('answers a permission request with the chosen option', async () => {
    const { runner, chunks, until, text } = make({ permission: true })
    await runner.open()
    const done = runner.prompt('hi', [])
    await until(chunk => chunk.type === 'permission_request')
    const request = chunks.find(chunk => chunk.type === 'permission_request')
    expect(request).toMatchObject({ toolName: 'Run ls', command: 'ls', toolInput: { command: 'ls' }, options: [{ optionId: 'ok', name: 'Allow', kind: 'allow_once' }] })
    expect(runner.isAwaitingPermission(request.blockId)).toBe(true)
    runner.resolvePermission(request.blockId, 'ok')
    await done
    expect(runner.isAwaitingPermission(request.blockId)).toBe(false)
    expect(text()).toContain('"optionId":"ok"')
  })

  it('stop answers a pending permission with cancelled', async () => {
    const { runner, until, text } = make({ permission: true })
    await runner.open()
    const done = runner.prompt('hi', [])
    await until(chunk => chunk.type === 'permission_request')
    runner.stop()
    await expect(done).resolves.toEqual({ stopReason: 'cancelled' })
    expect(text()).toContain('"outcome":"cancelled"')
  })

  it('stop kills the process when cancel is ignored', async () => {
    const original = runnerModule.deps.cancelGraceMs
    runnerModule.deps.cancelGraceMs = 100
    try {
      const { runner, until } = make({ hang: true, ignoreCancel: true })
      await runner.open()
      const done = runner.prompt('hi', [])
      await until(chunk => chunk.type === 'text')
      runner.stop()
      await expect(done).resolves.toEqual({ stopReason: 'cancelled' })
    } finally { runnerModule.deps.cancelGraceMs = original }
  })

  it('does not start a turn after stop', async () => {
    const { runner } = make()
    await runner.open()
    runner.stop()
    await expect(runner.prompt('hi', [])).resolves.toEqual({ stopReason: 'cancelled' })
  })

  it('steer sends the extension method', async () => {
    const { runner, until, text } = make({ hang: true })
    await runner.open()
    expect(runner.supportsSteering).toBe(true)
    const done = runner.prompt('hi', [])
    await until(chunk => chunk.type === 'text')
    await expect(runner.steer('also this')).resolves.toEqual({ outcome: 'injected' })
    await done
    expect(text()).toContain('steered:also this:promptRequired')
  })

  it('steer sends attached files with the message', async () => {
    const { runner, text, until } = make({ hang: true })
    await runner.open()
    const turn = runner.prompt('hi', [])
    await until(chunk => chunk.type === 'text')
    await runner.steer('see this', [{ type: 'text', name: 'a.txt', content: 'file-body' }])
    await turn
    expect(text()).toContain('block:--- Attached file: a.txt ---')
    expect(text()).toContain('file-body')
  })

  it('steer without a running turn reports no_turn', async () => {
    const { runner } = make()
    await runner.open()
    await expect(runner.steer('x')).resolves.toEqual({ outcome: 'no_turn' })
  })

  it('steer is unsupported when the adapter does not advertise it', async () => {
    const { runner } = make({ noSteering: true })
    await runner.open()
    expect(runner.supportsSteering).toBe(false)
    await expect(runner.steer('x')).resolves.toEqual({ outcome: 'unsupported' })
  })

  it('sets the provider before creating the session', async () => {
    const config = { providers: [{ id: 'p', type: 'custom', apiKey: 'sk-fake', baseURL: 'http://127.0.0.1:9' }] }
    vi.spyOn(runnerModule.deps, 'providerRoute').mockReturnValue({ env: {}, setProvider: { providerId: 'openai' } })
    const { runner, text } = make({ echoLog: true }, { providerId: 'p', model: 'custom-model', config })
    await runner.open()
    await runner.prompt('hi', [])
    const methods = JSON.parse(text()).map(([method]) => method)
    expect(methods.indexOf('providers/set')).toBeLessThan(methods.indexOf('session/new'))
    // The model travels with the provider route, not as a listed option.
    expect(methods).not.toContain('session/set_config_option')
  })

  it('keeps the description of a model the tool describes', () => {
    const listed = runnerModule.optionList([{ id: 'model', options: [{ value: 'default', name: 'Default', description: 'Opus 5.5' }] }], 'model')
    expect(listed).toEqual([{ id: 'default', name: 'Default', description: 'Opus 5.5' }])
  })

  it('asks Claude Code for readable thoughts unless the user set the display', () => {
    const { thinkingEnv } = runnerModule
    expect(thinkingEnv('claude-code', {})).toEqual({ CLAUDE_CODE_THINKING_DISPLAY: 'summarized' })
    expect(thinkingEnv('claude-code', { CLAUDE_CODE_THINKING_DISPLAY: 'omitted' })).toEqual({})
    expect(thinkingEnv('codex', {})).toEqual({})
  })

  it('probes modes and models without sending a prompt', async () => {
    const mockRunner = { open: vi.fn().mockResolvedValue({}), dispose: vi.fn().mockResolvedValue(), prompt: vi.fn(), configOptions: { modes: [{ id: 'agent', name: 'Agent' }], models: [{ id: 'small', name: 'Small' }] } }
    mockRunner.describeModels = vi.fn().mockResolvedValue(mockRunner.configOptions.models)
    const dispose = mockRunner.dispose
    vi.spyOn(runnerModule, 'createExternalRunner').mockReturnValue(mockRunner)
    await expect(external.probeBackend({ backend: 'codex', cwd: os.tmpdir(), config: {} })).resolves.toEqual(mockRunner.configOptions)
    expect(mockRunner.prompt).not.toHaveBeenCalled()
    expect(dispose).toHaveBeenCalled()
  })
})

describe('Codex tool bridge', () => {
  const tool = (execute = vi.fn(async () => ({ content: [{ type: 'text', text: 'created' }] }))) => ({
    name: 'manage_mcp', description: 'Manage', inputSchema: { type: 'object' }, execute,
  })

  it('gives Codex a stdio server of its own and asks before a write', async () => {
    const assigned = tool()
    const { runner, chunks, until, text } = make({ stdioBridge: true, bridgeCall: true }, { bridgeTools: [assigned] })
    await runner.open()
    const turn = runner.prompt('hi', [])
    await until(chunk => chunk.type === 'permission_request')
    expect(assigned.execute).not.toHaveBeenCalled()
    runner.resolvePermission(chunks.find(chunk => chunk.type === 'permission_request').blockId, 'allow')
    await turn
    expect(assigned.execute).toHaveBeenCalledOnce()
    expect(text()).toContain('created')
  })

  it('stopping ends a pending approval and the bridge without running the tool', async () => {
    const assigned = tool()
    const { runner, until } = make({ stdioBridge: true, bridgeCall: true }, { bridgeTools: [assigned] })
    await runner.open()
    const turn = runner.prompt('hi', [])
    await until(chunk => chunk.type === 'permission_request')
    runner.stop()
    await turn
    expect(assigned.execute).not.toHaveBeenCalled()
  })

  it('never shows the bridge token in the reply', async () => {
    const { runner, text } = make({ stdioBridge: true, leakToken: true }, { bridgeTools: [tool()] })
    await runner.open()
    await runner.prompt('hi', [])
    expect(text()).toBe('token [redacted]')
  })

  it('redacts the credentials of assigned tools', async () => {
    const { runner, text } = make({ stdioBridge: true, leakText: 'key tool-secret-123' }, { bridgeTools: [tool()], secretSources: [{ headers: [{ name: 'X-Api-Key', value: 'tool-secret-123' }] }] })
    await runner.open()
    await runner.prompt('hi', [])
    expect(text()).toBe('key [redacted]')
  })

  it('fails when Codex never reads the tool list', async () => {
    runnerModule.deps.bridgeStartMs = 50
    try {
      const { runner } = make({ stdioBridge: true, skipBridge: true }, { bridgeTools: [tool()] })
      await expect(runner.open()).rejects.toMatchObject({ code: 'bridge_failed' })
    } finally {
      runnerModule.deps.bridgeStartMs = 30000
    }
  })

  it('opens no bridge for a member without ClanKit tools', async () => {
    const { runner, text } = make({ echoLog: true })
    await runner.open()
    await runner.prompt('hi', [])
    expect(JSON.parse(text()).find(([method]) => method === 'session/new')[1].mcpServers).toEqual([])
  })
})
