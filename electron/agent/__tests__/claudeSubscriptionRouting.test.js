import { describe, it, expect, vi, afterAll } from 'vitest'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const require = createRequire(import.meta.url)
const { AgentLoop } = require('../agentLoop')

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-sub-routing-'))
const dataPath = path.join(root, 'data')
const memoryDir = path.join(root, 'memory')
fs.mkdirSync(path.join(memoryDir, 'users', 'u1'), { recursive: true })
fs.writeFileSync(path.join(memoryDir, 'users', 'u1', 'USER.md'), 'Prefers tea over coffee.')
afterAll(() => fs.rmSync(root, { recursive: true, force: true }))

const answer = (extra = {}) => ({
  text: 'Hello', contextWindow: 200000,
  usage: { inputTokens: 100, outputTokens: 7, cacheReadInputTokens: 20, cacheCreationInputTokens: 5, estimated: false },
  ...extra,
})

function makeLoop({ config = {}, grant = 'interactive-chat', turn } = {}) {
  const loop = new AgentLoop({
    provider: { type: 'claude_subscription', executablePath: '/x/claude' },
    customModel: 'haiku', dataPath, memoryDir, DoCPath: path.join(root, 'docs'), language: 'en',
    ...config,
  })
  loop.subscriptionGrant = grant
  loop._runSubscriptionTurn = vi.fn(turn ?? (async ({ onChunk }) => {
    onChunk({ type: 'text', text: 'Hello' })
    return answer()
  }))
  return loop
}

async function run(loop, { messages = [{ role: 'user', content: 'go' }], agentPrompts = {}, skills = [], mcp = [], tools = [], rag = null, attachments } = {}) {
  const chunks = []
  const result = await loop.run(messages, [], skills, chunk => chunks.push(chunk), attachments, agentPrompts, mcp, tools, rag)
  return { result, chunks, sent: loop._runSubscriptionTurn.mock.calls[0]?.[0] }
}

const loaded = {
  skills: [{ id: 'quarterly-report', name: 'Quarterly report', description: 'Writes reports', systemPrompt: 'SKILL BODY' }],
  mcp: [{ id: 'srv-1', name: 'ticket-server', description: 'Tickets' }],
  tools: [{ id: 'weather', name: 'Weather lookup', type: 'http', endpoint: 'https://example.test' }],
}

describe('Claude subscription routing', () => {
  it.each([
    ['no grant', null],
    ['the compaction grant', 'manual-compaction'],
  ])('refuses a run with %s before anything is sent', async (_, grant) => {
    const loop = makeLoop({ grant })
    await expect(run(loop)).rejects.toMatchObject({ name: 'ClaudeSubscriptionError', code: 'not_permitted' })
    expect(loop._runSubscriptionTurn).not.toHaveBeenCalled()
  })

  it('ignores a grant that only arrives through the config', async () => {
    const loop = makeLoop({ grant: null, config: { subscriptionGrant: 'interactive-chat' } })
    await expect(run(loop)).rejects.toMatchObject({ code: 'not_permitted' })
    expect(loop._runSubscriptionTurn).not.toHaveBeenCalled()
  })

  it('starts without a grant', () => {
    const loop = new AgentLoop({ provider: { type: 'claude_subscription' }, customModel: 'haiku', dataPath })
    expect(loop.subscriptionGrant).toBeNull()
  })

  it('streams the answer and returns the text', async () => {
    const loop = makeLoop()
    const { result, chunks, sent } = await run(loop)
    expect(result).toBe('Hello')
    expect(chunks[0]).toEqual({ type: 'text', text: 'Hello' })
    expect(sent).toMatchObject({ executablePath: '/x/claude', model: 'haiku', messages: [{ role: 'user', content: 'go' }] })
    expect(sent.signal).toBe(loop._abortController.signal)
  })

  it('runs in an empty folder inside the data directory', async () => {
    const { sent } = await run(makeLoop())
    expect(sent.cwd).toBe(path.join(dataPath, 'claude-subscription', 'cwd'))
    expect(fs.readdirSync(sent.cwd)).toEqual([])
  })

  it('reports usage and the context window', async () => {
    const loop = makeLoop()
    const { chunks } = await run(loop)
    expect(chunks.at(-1)).toMatchObject({
      type: 'context_update',
      metrics: { inputTokens: 100, outputTokens: 7, effectiveInputTokens: 125, maxTokens: 200000 },
    })
    expect(loop.contextManager.getMetrics().cacheReadInputTokens).toBe(20)
    expect(loop.anthropicClient.resolveModel()).toBe('haiku')
    expect(loop.getContextSnapshot()).toMatchObject({ model: 'haiku', tools: [] })
    expect(loop.getContextSnapshot().systemPrompt).toBe(loop._runSubscriptionTurn.mock.calls[0][0].systemPrompt)
  })

  it('trusts the window the program reports over a guessed one', async () => {
    const { chunks } = await run(makeLoop({ config: { modelContextWindow: 1000000 } }))
    expect(chunks.at(-1).metrics).toMatchObject({ maxTokens: 200000 })
  })

  it('offers no tools, skills or integrations', async () => {
    const loop = makeLoop({ config: { mode: 'productivity', chatWorkingPath: root } })
    const { sent } = await run(loop, { ...loaded, agentPrompts: { systemAgentId: 'a1', systemAgentName: 'Ada', systemAgentPrompt: 'You are Ada.' } })
    expect(sent.systemPrompt).toContain('NO TOOLS IN THIS CHAT')
    expect(sent.systemPrompt).toContain('You are Ada.')
    for (const name of ['quarterly-report', 'ticket-server', 'Weather lookup', 'SKILL BODY', 'load_skill', 'execute_shell',
      'file_operation', 'web_fetch', 'todo_manager', 'update_memory', 'search_chat_history', 'search_mcp_tools',
      'background_task', 'manage_', 'FILE PLACEMENT', 'AGENT IDS']) {
      expect(sent.systemPrompt).not.toContain(name)
    }
    expect(sent).not.toHaveProperty('tools')
    expect(loop.getLoadedSkills().size).toBe(0)
  })

  it('keeps memory, retrieved knowledge and the history of earlier tool calls', async () => {
    const messages = [
      { role: 'user', content: 'Read the file' },
      { role: 'assistant', content: 'Read it.', toolCalls: [{ name: 'file_operation', input: { path: 'a.txt' }, output: 'FILE CONTENT' }] },
      { role: 'user', content: 'Summarize it' },
    ]
    const { sent } = await run(makeLoop(), {
      messages,
      agentPrompts: { userAgentId: 'u1' },
      rag: [{ text: 'The launch is in March.', documentName: 'plan.md' }],
    })
    expect(sent.systemPrompt).toContain('Prefers tea over coffee.')
    expect(sent.systemPrompt).toContain('The launch is in March.')
    expect(sent.messages.some(m => m.toolCalls || m.tool_calls)).toBe(false)
    expect(JSON.stringify(sent.messages)).toContain('FILE CONTENT')
    expect(JSON.stringify(sent.messages.filter(m => m.role === 'assistant'))).not.toContain('FILE CONTENT')
  })

  it('returns the partial answer after stop', async () => {
    const loop = makeLoop({
      turn: ({ signal }) => new Promise(resolve => signal.addEventListener('abort', () => resolve(answer({ text: 'Part' })))),
    })
    const pending = run(loop)
    await vi.waitFor(() => expect(loop._runSubscriptionTurn).toHaveBeenCalled())
    loop.stop()
    await expect(pending).resolves.toMatchObject({ result: 'Part' })
  })

  it('sends no usage update when nothing was used', async () => {
    const none = { inputTokens: 0, outputTokens: 0, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, estimated: true }
    const { chunks } = await run(makeLoop({ turn: async () => answer({ text: '', usage: none, contextWindow: null }) }))
    expect(chunks).toEqual([])
  })

  it('passes a failure on unchanged', async () => {
    const failure = Object.assign(new Error('limit'), { name: 'ClaudeSubscriptionError', code: 'usage_limit' })
    await expect(run(makeLoop({ turn: async () => { throw failure } }))).rejects.toBe(failure)
  })

  it('does not compact', async () => {
    const loop = makeLoop()
    await expect(loop.compactStandalone([{ role: 'user', content: 'x' }], [], [], () => {}))
      .rejects.toMatchObject({ name: 'ClaudeSubscriptionError', code: 'compaction_unsupported' })
    expect(loop._runSubscriptionTurn).not.toHaveBeenCalled()
  })
})
