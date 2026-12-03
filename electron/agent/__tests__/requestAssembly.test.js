// @vitest-environment node
import { describe, it, expect, vi, afterEach } from 'vitest'
import os from 'os'
import path from 'path'

const { AgentLoop, applyAnthropicPromptCaching } = require('../agentLoop')
const { mcpManager } = require('../mcp/McpManager')
const spb = require('../systemPromptBuilder')

const EPH = { type: 'ephemeral' }
afterEach(() => vi.restoreAllMocks())

const base = {
  customModel: 'm', modelContextWindow: 100000,
  dataPath: os.tmpdir(), DoCPath: path.join(os.tmpdir(), 'aidoc-request-assembly'),
}

function openAiLoop(extra = {}) {
  const loop = new AgentLoop({ ...base, provider: { type: 'openrouter', apiKey: 'k', baseURL: 'http://localhost:1', model: 'm' }, ...extra })
  const calls = []
  loop.anthropicClient.getClient = () => ({ chat: { completions: { create: async params => {
    calls.push(params)
    return (async function* () { yield { choices: [{ delta: { content: 'done' }, finish_reason: 'stop' }] } })()
  } } } })
  return { loop, calls }
}

const run = (loop, messages, agentPrompts = {}, mcp = []) =>
  loop.run(messages, [], [], () => {}, undefined, agentPrompts, mcp, [])

describe('assigned task', () => {
  it('is added after the user’s own words instead of replacing them', async () => {
    const { loop, calls } = openAiLoop()
    await run(loop, [{ role: 'user', content: 'Compare A and B, answer in French' }], { assignedTask: 'Cover A only' })
    const last = calls[0].messages.filter(m => m.role === 'user').pop()
    const text = typeof last.content === 'string' ? last.content : last.content.map(b => b.text).join('\n')
    expect(text).toContain('Compare A and B, answer in French')
    expect(text).toContain('Cover A only')
    expect(text.indexOf('Compare')).toBeLessThan(text.indexOf('Cover A only'))
  })
})

describe('sub-agent context', () => {
  it('carries the tools and MCP servers of the running agent', async () => {
    const { loop } = openAiLoop()
    const mcp = [{ id: 'm1', name: 'Tracker' }]
    const http = [{ id: 'logs', name: 'Logs', method: 'GET' }]
    await loop.run([{ role: 'user', content: 'hi' }], [], [], () => {}, undefined, {}, mcp, http)
    expect(loop._buildSubagentParentContext()).toMatchObject({ mcpServers: mcp, httpTools: http })
  })
})

describe('retrieval query', () => {
  it('uses the chat memory override instead of retrieving global agent memory', async () => {
    const spy = vi.spyOn(spb, 'resolveMemoryContentForPrompt').mockResolvedValue('global memory')
    const { loop, calls } = openAiLoop()
    await run(loop, [{ role: 'user', content: 'hello' }], { systemAgentId: 's1', memoryOverride: 'local memory' })
    expect(spy).not.toHaveBeenCalled()
    expect(JSON.stringify(calls[0].messages)).toContain('local memory')
    expect(JSON.stringify(calls[0].messages)).not.toContain('global memory')
  })

  it('uses what the user typed, not the handoff text of the last message', async () => {
    const spy = vi.spyOn(spb, 'resolveMemoryContentForPrompt').mockResolvedValue(null)
    const { loop } = openAiLoop()
    await run(loop, [
      { role: 'user', content: 'what did I say about tea?' },
      { role: 'user', content: '[Mia]: here is my view\n\n[Bo, you have been addressed above.]' },
    ], { systemAgentId: 's1', userAgentId: 'u1', userTexts: ['what did I say about tea?'] })
    expect(spy.mock.calls.map(c => c[2])).toEqual(['what did I say about tea?', 'what did I say about tea?'])
  })
})

describe('prompt caching', () => {
  it('marks the stable part of the system prompt and leaves the changing part after it', () => {
    const out = applyAnthropicPromptCaching({ systemPrompt: 'stable|changing', stableChars: 6, messages: [], tools: [] })
    expect(out.system).toEqual([
      { type: 'text', text: 'stable', cache_control: EPH },
      { type: 'text', text: '|changing' },
    ])
  })

  it('never sends the boundary marker, and puts memory, date and knowledge after it', async () => {
    const built = spb.buildSystemPrompt({ dataPath: os.tmpdir() }, [], [], [], [], { systemAgentName: 'Mia' }, { userMd: 'likes tea' }, [{ text: 'passage', documentName: 'd' }])
    const at = built.indexOf(spb.VOLATILE_MARK)
    expect(at).toBeGreaterThan(0)
    for (const part of ['likes tea', 'CURRENT DATE:', 'passage']) expect(built.indexOf(part)).toBeGreaterThan(at)
    expect(built.indexOf('## MEMORY RECALL')).toBeLessThan(at)

    const { loop, calls } = openAiLoop()
    await run(loop, [{ role: 'user', content: 'hi' }])
    expect(JSON.stringify(calls[0].messages)).not.toContain(spb.VOLATILE_MARK.trim())
    expect(loop.contextSnapshot.systemPrompt).not.toContain(spb.VOLATILE_MARK.trim())
  })
})

describe('Gemini tool declarations', () => {
  it('include tools loaded during the turn in the next request', async () => {
    vi.spyOn(mcpManager, 'getToolSchemas').mockResolvedValue([{ serverId: 'srv12345', serverName: 'srv', tool: { name: 'lookup' } }])
    const loop = new AgentLoop({ ...base, provider: { type: 'google', apiKey: 'k', baseURL: 'http://localhost:1', model: 'm' } })
    const declared = []
    loop.geminiClient.getClient = () => ({ models: { generateContent: async config => {
      declared.push(config.config.tools[0].functionDeclarations.map(d => d.name))
      return declared.length === 1
        ? { candidates: [{ content: { parts: [] } }], functionCalls: [{ name: 'search_mcp_tools', args: { server_names: ['srv'] } }] }
        : { candidates: [{ content: { parts: [{ text: 'done' }] } }], functionCalls: [] }
    } } })
    await run(loop, [{ role: 'user', content: 'go' }], {}, [{ id: 'srv12345', name: 'srv' }])
    expect(declared[0]).not.toContain('mcp_srv12345_lookup')
    expect(declared[1]).toContain('mcp_srv12345_lookup')
  })
})

describe('role rules about unknown subjects', () => {
  const { roleRules } = require('../promptBlocks')

  it('apply only to subjects the persona names as unknown', () => {
    expect(roleRules(false, 'Lin')).toMatch(/covers only the subjects your persona names/i)
    expect(roleRules(false, 'Lin')).toMatch(/your own day, work and life/i)
    expect(roleRules(true, 'Lin')).toContain('只限 persona 点名说不懂的领域')
  })
})

describe('basic rules about unclear targets', () => {
  const { coreRules } = require('../promptBlocks')

  it('ask which one is meant when a requested action matches nothing or several things', () => {
    expect(coreRules(false)).toMatch(/matches nothing or several things.*ask which one they mean/i)
    expect(coreRules(true)).toMatch(/一个都对不上.*问用户指的是哪一个/)
  })
})
