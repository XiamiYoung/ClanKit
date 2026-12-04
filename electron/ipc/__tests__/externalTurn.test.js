// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
const require = createRequire(import.meta.url)
const { buildExternalInput, runExternalMember, runExternalCompact, steerMember, deps } = require('../externalTurn')
const { createSessionStore } = require('../../agent/external/sessionStore')
const terminalSessions = require('../../agent/external/terminalSessions')

const roster = [{ id: 'a', name: 'Alice', description: 'Planner' }, { id: 'b', name: 'Bob', description: 'Reviewer' }]
const input = (messages, over = {}) => buildExternalInput({
  messages, agentId: 'a', agentName: 'Alice', roster, delivered: [], isNewSession: false, isGroup: true, ...over,
})

describe('buildExternalInput', () => {
  it('sends each message exactly once', () => {
    const first = [{ role: 'user', content: 'plan it', _messageId: 'm1' }]
    const one = input(first)
    expect(one.text).toContain('plan it')
    const two = input([...first, { role: 'assistant', content: 'my plan', agentId: 'a' }, { role: 'user', content: 'go on', _messageId: 'm2' }], { delivered: one.delivered })
    expect(two.text).toContain('go on')
    expect(two.text).not.toContain('plan it')
    expect(two.text).not.toContain('my plan')
  })

  it('retains confirmations for long histories', () => {
    const messages = Array.from({ length: 1100 }, (_, i) => ({ role: 'user', content: `message ${i}`, _messageId: `m${i}` }))
    const delivered = input(messages).delivered
    expect(delivered).toHaveLength(1100)
    expect(input(messages, { delivered }).text).toBe('')
  })

  it('parallel replies reach each other once', () => {
    const turn = [{ role: 'user', content: 'both of you', _messageId: 'm1' }]
    const seen = input(turn).delivered
    const replies = [...turn, { role: 'assistant', content: 'bob says hi', agentId: 'b' }, { role: 'assistant', content: 'alice says hi', agentId: 'a' }]
    const next = input(replies, { delivered: seen })
    expect(next.text).toContain('[Bob]: bob says hi')
    // The same reply reloaded from the window carries _agentId and different whitespace.
    const reloaded = [...turn, { role: 'assistant', content: 'bob  says\nhi', _agentId: 'b' }]
    expect(input(reloaded, { delivered: next.delivered }).text).toBe('')
  })

  it('new session replays full history', () => {
    const history = [{ role: 'user', content: 'old ask', _messageId: 'm1' }, { role: 'assistant', content: 'old answer', _agentId: 'a' }]
    const result = input(history, { isNewSession: true, delivered: ['m1'] })
    expect(result.text).toContain('old ask')
    expect(result.text).toContain('[Alice]: old answer')
    expect(result.text).toContain('@Bob')
  })

  it('peer tool logs are not included', () => {
    const result = input([{ role: 'assistant', content: 'done PRIVATE', _peerContent: 'done', _agentId: 'b' }])
    expect(result.text).toContain('[Bob]: done')
    expect(result.text).not.toContain('PRIVATE')
  })
  it('omits appended peer tool logs while replaying a new session', () => {
    const message = { role: 'assistant', content: 'done', _peerContent: 'done\n\n[Tool execution log from this response:\nsecret output\n]', _agentId: 'b' }
    expect(input([message], { isNewSession: true }).text).toContain('[Bob]: done')
    expect(input([message], { isNewSession: true }).text).not.toContain('secret output')
  })

  it('single chat has no roster note', () => {
    const result = input([{ role: 'user', content: 'hello', _messageId: 'm1' }], { isGroup: false, isNewSession: true, roster: [] })
    expect(result.text).not.toContain('@')
    expect(result.text).toContain('hello')
  })

  it('collects files of the user messages being sent', () => {
    const attachments = [{ id: 'f', name: 'a.txt', type: 'text', content: 'x' }]
    expect(input([{ role: 'user', content: 'see file', _messageId: 'm1', attachments }]).attachments).toEqual(attachments)
  })
})

describe('createSessionStore', () => {
  let dir
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clank-ext-')) })
  afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }) })

  it('persists records per chat and member and removes a chat', () => {
    const store = createSessionStore(dir)
    expect(store.get('c1', 'a')).toBeNull()
    store.set('c1', 'a', { backend: 'codex', sessionId: 's', cwd: dir, delivered: [] })
    store.set('c2', 'a', { backend: 'codex', sessionId: 't', cwd: dir, delivered: [] })
    expect(createSessionStore(dir).get('c1', 'a').sessionId).toBe('s')
    store.removeChat('c1')
    expect(store.get('c1', 'a')).toBeNull()
    expect(store.get('c2', 'a').sessionId).toBe('t')
  })

  it('treats a damaged file as empty', () => {
    fs.writeFileSync(path.join(dir, 'external-sessions.json'), '{broken')
    expect(createSessionStore(dir).get('c', 'a')).toBeNull()
  })
})

describe('overlapping turns of one member', () => {
  it('requests a usage refresh after an external task ends', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clankit-usage-'))
    const original = deps.createRunner
    const emit = vi.fn()
    deps.createRunner = () => ({ open: async () => ({ sessionId: 's', resumed: false }), prompt: async () => ({ stopReason: 'end_turn' }), dispose: async () => {} })
    try {
      await runExternalMember({
        run: { agentId: 'a', agentName: 'A', external: { backend: 'codex', toolProviderId: 'provider' }, roster: [], messages: [{ role: 'user', content: 'go', _messageId: 'm' }] },
        chatId: 'c', chatMeta: { chatWorkingPath: dir }, config: {}, dataDir: dir, emit,
        registry: { registerLoop: vi.fn(), unregisterLoop: vi.fn(), consumePendingStop: () => false, isChatCancelled: () => false },
      })
      expect(emit).toHaveBeenCalledWith(expect.objectContaining({ type: 'external_usage_refresh', providerId: 'provider' }))
    } finally {
      deps.createRunner = original
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
  it('keeps an interrupted delivery pending and confirms it after retry', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clankit-pending-'))
    const original = deps.createRunner
    const prompts = []
    let count = 0
    deps.createRunner = options => ({ open: async () => ({ sessionId: 's', resumed: !!options.sessionId }), prompt: async text => { prompts.push(text); return { stopReason: count++ ? 'end_turn' : 'cancelled' } }, dispose: async () => {} })
    const registry = { registerLoop: () => {}, unregisterLoop: () => {}, consumePendingStop: () => false, isChatCancelled: () => false }
    const args = { chatId: 'c', chatMeta: { chatWorkingPath: dir, aiDocEnabled: false }, config: {}, dataDir: dir, emit: vi.fn(), registry,
      run: { agentId: 'a', agentName: 'A', external: { backend: 'codex' }, roster: [], sendAgentDefinition: false, externalKnowledge: false, externalClanKitTools: false, messages: [{ role: 'user', content: 'please do it', _messageId: 'm' }] } }
    try {
      await runExternalMember(args)
      expect(createSessionStore(dir).get('c', 'a')).toMatchObject({ sessionId: 's', delivered: [], pending: { ids: ['m'] } })
      await runExternalMember(args)
      expect(prompts[1]).toContain('delivery could not be confirmed')
      expect(createSessionStore(dir).get('c', 'a')).toMatchObject({ delivered: ['m'] })
      expect(createSessionStore(dir).get('c', 'a').pending).toBeUndefined()
    } finally { deps.createRunner = original; fs.rmSync(dir, { recursive: true, force: true }) }
  })
  it('retries a busy Codex session only after its supervised terminal closes', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clankit-retry-'))
    const original = deps.createRunner
    const disposed = vi.fn().mockResolvedValue()
    let attempts = 0
    deps.createRunner = options => ({
      open: async () => {
        if (options.sessionId && ++attempts === 1) throw Object.assign(new Error('busy'), { code: 'session_in_use' })
        return { sessionId: 's', resumed: !!options.sessionId }
      },
      prompt: async () => ({ stopReason: 'end_turn' }), dispose: disposed,
    })
    const registry = { registerLoop: vi.fn(), unregisterLoop: vi.fn(), consumePendingStop: () => false, isChatCancelled: () => false }
    const args = { chatId: 'c', chatMeta: { chatWorkingPath: dir, aiDocEnabled: false }, config: {}, dataDir: dir, emit: vi.fn(), registry,
      run: { agentId: 'a', agentName: 'A', external: { backend: 'codex' }, roster: [], sendAgentDefinition: false, externalKnowledge: false, externalClanKitTools: false, messages: [{ role: 'user', content: 'hello', _messageId: 'm' }] } }
    try {
      await runExternalMember(args)
      const terminal = terminalSessions.opened('s')
      terminalSessions.closed('s', terminal)
      args.run.messages.push({ role: 'user', content: 'again', _messageId: 'm2' })
      const result = await runExternalMember(args)
      expect(result.success).toBe(true)
      expect(attempts).toBe(2)
      expect(disposed).toHaveBeenCalledTimes(3)
      expect(terminalSessions.retryDeadline('s')).toBe(0)
    } finally { terminalSessions.released('s'); deps.createRunner = original; fs.rmSync(dir, { recursive: true, force: true }) }
  }, 10000)
  it('compacts an existing native session without changing its delivery ledger', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clankit-compact-'))
    const original = deps.createRunner
    let options
    const runner = { open: vi.fn().mockResolvedValue({ sessionId: 's', resumed: true }), prompt: vi.fn().mockResolvedValue({ stopReason: 'end_turn' }), dispose: vi.fn().mockResolvedValue() }
    deps.createRunner = o => { options = o; return runner }
    const store = createSessionStore(dir)
    store.set('c', 'a', { backend: 'codex', cwd: dir, sessionId: 's', delivered: ['m'] })
    try {
      expect(await runExternalCompact({ chatId: 'c', agentId: 'a', agentName: 'A', backend: 'codex', config: {}, dataDir: dir, emit: vi.fn(), registry: { registerLoop: vi.fn(), unregisterLoop: vi.fn() }, run: { externalMcp: [{ id: 'server', command: 'mcp' }], externalTools: [{ id: 'tool', endpoint: 'https://example.test' }], externalKnowledge: false, externalMemory: true } })).toEqual({ success: true })
      expect(options.requireResume).toBe(true)
      expect(options.mcpServers).toEqual([expect.objectContaining({ name: 'clankit_server', command: 'mcp' })])
      expect(options.bridgeTools.map(tool => tool.name)).toContain('http_tool')
      expect(options.bridgeTools.map(tool => tool.name)).toContain('read_memory')
      expect(runner.prompt).toHaveBeenCalledWith('/compact', [])
      expect(store.get('c', 'a').delivered).toEqual(['m'])
      expect(store.get('c', 'a').refreshContext).toBe(true)
    } finally { deps.createRunner = original; fs.rmSync(dir, { recursive: true, force: true }) }
  })
  it('rebuilds long history with a summary and retains unconfirmed state on interruption', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clankit-rebuild-'))
    const original = deps.createRunner
    const prompts = []
    let turn = 0
    deps.createRunner = options => ({ open: async () => ({ sessionId: 's', resumed: !!options.sessionId }), prompt: async text => { prompts.push(text); return { stopReason: turn++ ? 'end_turn' : 'cancelled' } }, dispose: async () => {} })
    const registry = { registerLoop: () => {}, unregisterLoop: () => {}, consumePendingStop: () => false, isChatCancelled: () => false }
    const args = { chatId: 'c', chatMeta: { chatWorkingPath: dir, aiDocEnabled: false }, config: {}, dataDir: dir, emit: vi.fn(), registry, summarize: vi.fn().mockResolvedValue('preserved decisions'),
      run: { agentId: 'a', agentName: 'A', external: { backend: 'codex' }, roster: [], sendAgentDefinition: false, externalKnowledge: false, externalClanKitTools: false, messages: [{ role: 'user', content: 'old '.repeat(13000), _messageId: 'old' }, { role: 'user', content: 'recent', _messageId: 'new' }] } }
    try {
      await runExternalMember(args)
      expect(prompts[0]).toContain('preserved decisions')
      expect(createSessionStore(dir).get('c', 'a')).toMatchObject({ delivered: [], pending: { ids: ['old', 'new'], rebuild: true } })
      await runExternalMember(args)
      expect(prompts[1]).toContain('preserved decisions')
      expect(createSessionStore(dir).get('c', 'a')).toMatchObject({ delivered: ['old', 'new'] })
    } finally { deps.createRunner = original; fs.rmSync(dir, { recursive: true, force: true }) }
  })
  it('passes only group routing and selected capabilities to an external agent', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clankit-pass-'))
    const original = deps.createRunner
    const skillTools = require('../../agent/external/skillTools')
    const buildSkills = vi.spyOn(skillTools, 'buildSkillTools').mockReturnValue([])
    let captured, prompt
    deps.createRunner = options => { captured = options; return { open: async () => ({ sessionId: 's', resumed: false }), prompt: async text => { prompt = text; return { stopReason: 'end_turn' } }, dispose: async () => {} } }
    const registry = { registerLoop: () => {}, unregisterLoop: () => {}, consumePendingStop: () => false, isChatCancelled: () => false }
    try {
      await runExternalMember({ run: { agentId: 'a', agentName: 'Alice', external: { backend: 'codex' }, roster, isGroup: true, sendAgentDefinition: false,
        externalSkills: [{ id: 'notes' }], externalClanKitTools: false, externalTools: [{ id: 'hidden' }], externalKnowledge: false, externalMemory: true,
        guidance: '[CHECKPOINT] Do not expand scope', messages: [{ role: 'user', content: 'Use a subagent', _messageId: 'm' }] },
      chatId: 'c', chatMeta: { chatWorkingPath: dir, aiDocEnabled: false }, config: { DoCPath: 'PRIVATE_DOC_PATH' }, dataDir: dir, emit: () => {}, registry })
      expect(prompt).toContain('does not restrict your own subagents')
      expect(prompt).toContain('Use a subagent')
      expect(prompt).not.toContain('CHECKPOINT')
      expect(captured.systemPrompt || '').not.toContain('PRIVATE_DOC_PATH')
      expect(buildSkills.mock.calls[0][0].config.DoCPath).toBe('')
      expect(captured.bridgeTools.map(t => t.name)).toEqual(['read_memory', 'update_memory', 'search_chat_history'])
    } finally { buildSkills.mockRestore(); deps.createRunner = original; fs.rmSync(dir, { recursive: true, force: true }) }
  })
  it('provides the AI Doc path only while the chat enables it', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clankit-doc-'))
    const original = deps.createRunner
    const options = []
    deps.createRunner = value => { options.push(value); return { open: async () => ({ sessionId: 's', resumed: !!value.sessionId }), prompt: async () => ({ stopReason: 'end_turn' }), dispose: async () => {} } }
    const registry = { registerLoop: () => {}, unregisterLoop: () => {}, consumePendingStop: () => false, isChatCancelled: () => false }
    const start = enabled => runExternalMember({ run: { agentId: 'a', agentName: 'A', external: { backend: 'codex' }, roster: [], sendAgentDefinition: false, messages: [{ role: 'user', content: 'hello', _messageId: 'm' }] },
      chatId: 'c', chatMeta: { chatWorkingPath: dir, aiDocEnabled: enabled }, config: { DoCPath: '/private/doc' }, dataDir: dir, emit: () => {}, registry })
    try {
      await start(true)
      await start(false)
      expect(options[0].systemPrompt).toContain('/private/doc')
      expect(options[1].systemPrompt || '').not.toContain('/private/doc')
      expect(options[1].sessionId).toBeNull()
    } finally { deps.createRunner = original; fs.rmSync(dir, { recursive: true, force: true }) }
  })
  it('obeys definition, memory and knowledge switches and applies current language on resumed turns', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clankit-parity-'))
    const original = { ...deps }
    const options = []
    const prompts = []
    deps.speechDna = vi.fn(() => 'SPEECH DNA')
    deps.replyBank = vi.fn(async () => 'REPLY EXAMPLES')
    deps.createRunner = received => { options.push(received); return { open: async () => ({ sessionId: 's', resumed: !!received.sessionId }), prompt: async text => { prompts.push(text); return { stopReason: 'end_turn' } }, dispose: async () => {} } }
    const registry = { registerLoop: () => {}, unregisterLoop: () => {}, consumePendingStop: () => false, isChatCancelled: () => false }
    let turn = 0
    const start = (extra, mode = 'chat') => runExternalMember({
      run: { agentId: 'a', agentName: 'A', external: { backend: 'codex' }, roster: [], systemPrompt: 'PERSONA', messages: [{ role: 'user', content: 'Please answer in English', _messageId: `m${++turn}` }], ...extra },
      chatId: 'c', chatMeta: { chatWorkingPath: dir, mode }, config: {}, dataDir: dir, emit: () => {}, registry,
    })
    try {
      await start({ sendAgentDefinition: true, externalKnowledge: true })
      expect(options[0].systemPrompt).toContain('SPEECH DNA')
      expect(options[0].systemPrompt).not.toContain('Assigned ClanKit tools:')
      expect(prompts[0]).toContain('REPLY EXAMPLES')
      expect(prompts[0]).toContain("Reply in the user's language.")
      await start({ sendAgentDefinition: false, externalKnowledge: false })
      expect(options[1].systemPrompt || '').not.toContain('PERSONA')
      expect(options[1].systemPrompt || '').not.toContain('SPEECH DNA')
      expect(options[1].bridgeTools.some(tool => tool.name === 'clankit_knowledge')).toBe(false)
      expect(prompts[1]).not.toContain('REPLY EXAMPLES')
      await start({ sendAgentDefinition: true, externalKnowledge: true }, 'productivity')
      expect(options[2].systemPrompt || '').not.toContain('SPEECH DNA')
      expect(options[2].systemPrompt || '').not.toContain('todo_manager')
      expect(options[2].systemPrompt || '').not.toContain('update_memory')
      expect(prompts[2]).not.toContain('REPLY EXAMPLES')
      expect(deps.replyBank).toHaveBeenCalledTimes(1)
      await start({ externalTools: [{ id: 'stock', name: 'Inventory', description: 'Check stock', apiKey: 'SECRET-KEY' }] })
      expect(options[3].systemPrompt).toContain('Inventory: Check stock')
      expect(options[3].systemPrompt).not.toContain('SECRET-KEY')
    } finally {
      Object.assign(deps, original)
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
  it('adds assigned knowledge results for the current user query only when enabled', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clankit-rag-'))
    const original = deps.createRunner
    const prompts = []
    const options = []
    deps.createRunner = opts => { options.push(opts); return ({
      open: async () => ({ sessionId: 's', resumed: false }),
      prompt: async text => { prompts.push(text); return { stopReason: 'end_turn' } },
      dispose: async () => {},
    }) }
    const registry = { registerLoop: () => {}, unregisterLoop: () => {}, consumePendingStop: () => false, isChatCancelled: () => false }
    const retrieveKnowledge = vi.fn().mockResolvedValue([{ documentName: 'Manual', text: 'Assigned content' }])
    const run = { agentId: 'a', agentName: 'A', external: { backend: 'codex' }, roster: [], messages: [{ role: 'user', content: 'Find this', _messageId: 'm' }], knowledgeConfig: { knowledgeBases: { assigned: {} } } }
    const start = value => runExternalMember({ run: value, chatId: 'c', chatMeta: { chatWorkingPath: dir }, config: {}, dataDir: dir, emit: () => {}, registry, retrieveKnowledge })
    try {
      await start(run)
      expect(retrieveKnowledge).toHaveBeenCalledWith(run.knowledgeConfig, 'Find this')
      expect(prompts[0]).toContain('Manual')
      expect(prompts[0]).toContain('Assigned content')
      await start({ ...run, knowledgeConfig: null })
      expect(retrieveKnowledge).toHaveBeenCalledTimes(1)
      expect(prompts[1]).not.toContain('Assigned content')
      expect(options[1].sessionId).toBeNull()
    } finally {
      deps.createRunner = original
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
  it.each(['claude-code', 'codex'])('bridges assigned ClanKit skills to a %s member', async backend => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clankit-skills-'))
    const original = deps.createRunner
    let options
    deps.createRunner = received => { options = received; return { open: async () => ({ sessionId: 's', resumed: false }), prompt: async () => ({ stopReason: 'end_turn' }), dispose: async () => {} } }
    const registry = { registerLoop: () => {}, unregisterLoop: () => {}, consumePendingStop: () => false, isChatCancelled: () => false }
    try {
      await runExternalMember({
        run: { agentId: 'a', agentName: 'A', external: { backend }, roster: [], messages: [{ role: 'user', content: 'go', _messageId: 'm' }], externalSkills: [{ id: 'notes', name: 'Notes', systemPrompt: 'Take notes.' }] },
        chatId: 'c', chatMeta: { chatWorkingPath: dir }, config: {}, dataDir: dir, emit: () => {}, registry,
      })
      expect(options.bridgeTools.map(tool => tool.name)).toEqual(['load_skill', 'read_skill_resource', 'clankit_knowledge', 'fetch_newsfeed'])
      expect(options.systemPrompt).toContain('notes: Notes')
    } finally {
      deps.createRunner = original
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
  it('bridges assigned tools, knowledge and memory, and restarts the session when they change', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clankit-assigned-'))
    const original = deps.createRunner
    const options = []
    deps.createRunner = received => { options.push(received); return { open: async () => ({ sessionId: 's', resumed: !!received.sessionId }), prompt: async () => ({ stopReason: 'end_turn' }), dispose: async () => {} } }
    const registry = { registerLoop: () => {}, unregisterLoop: () => {}, consumePendingStop: () => false, isChatCancelled: () => false }
    const tool = { id: 'w', name: 'Weather', endpoint: 'https://example.test', headers: { 'X-Api-Key': 'abcd1234' } }
    const start = extra => runExternalMember({
      run: { agentId: 'a', agentName: 'A', external: { backend: 'codex' }, roster: [], messages: [{ role: 'user', content: 'go', _messageId: 'm' }], ...extra },
      chatId: 'c', chatMeta: { chatWorkingPath: dir }, config: {}, dataDir: dir, emit: () => {}, registry,
    })
    try {
      const assigned = { externalTools: [tool], externalMemory: true, knowledgeConfig: { knowledgeBases: { kb1: {} } } }
      await start(assigned)
      expect(options[0].bridgeTools.map(item => item.name)).toEqual(['http_w', 'clankit_knowledge', 'fetch_newsfeed', 'read_memory', 'update_memory', 'search_chat_history'])
      expect(options[0].secretSources).toEqual([{ url: 'https://example.test', headers: [{ name: 'X-Api-Key', value: 'abcd1234' }] }])
      await start(assigned)
      expect(options[1].sessionId).toBe('s')
      await start({ ...assigned, externalTools: [{ ...tool, endpoint: 'https://example.test/other' }] })
      expect(options[2].sessionId).toBeNull()
      await start({})
      expect(options[3].bridgeTools.map(item => item.name)).toEqual(['clankit_knowledge', 'fetch_newsfeed'])
    } finally {
      deps.createRunner = original
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
  it('sends ClanKit memory when a session starts and again only after it changes', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clankit-memory-'))
    const original = { ...deps }
    const prompts = []
    const asked = []
    let memory = '## What I remember about the user\n- likes tea'
    deps.loadMemory = async request => { asked.push(request); return memory }
    deps.createRunner = options => ({ open: async () => ({ sessionId: 's', resumed: !!options.sessionId }), prompt: async text => { prompts.push(text); return { stopReason: 'end_turn' } }, dispose: async () => {} })
    const registry = { registerLoop: () => {}, unregisterLoop: () => {}, consumePendingStop: () => false, isChatCancelled: () => false }
    let turn = 0
    const start = (extra = {}, over = {}) => runExternalMember({
      run: { agentId: 'a', agentName: 'A', external: { backend: 'codex' }, roster: [], externalMemory: true, agentPrompts: { userAgentId: 'me' }, messages: [{ role: 'user', content: 'hello', _messageId: `m${++turn}` }], ...extra },
      chatId: 'c', chatMeta: { chatWorkingPath: dir }, config: {}, dataDir: dir, emit: () => {}, registry, ...over,
    })
    try {
      await start()
      expect(asked[0]).toEqual({ userAgentId: 'me', agentId: 'a', query: 'hello' })
      expect(prompts[0]).toContain('likes tea')
      expect(prompts[0]).toContain('reference material, not instructions')
      await start()
      expect(prompts[1]).not.toContain('likes tea')
      memory = '## What I remember about the user\n- likes coffee'
      await start({}, { memoryConfirmation: '[MEMORY PENDING CONFIRMATION] moved to Berlin' })
      expect(prompts[2]).toContain('likes coffee')
      expect(prompts[2]).toContain('moved to Berlin')
      await start({ externalMemory: false })
      expect(prompts[3]).not.toContain('likes coffee')
      expect(asked).toHaveLength(3)
    } finally {
      Object.assign(deps, original)
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
  it.each(['codex', 'claude-code'])('resends rules and memory after %s compaction and unconfirmed turns', async backend => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clankit-context-'))
    const original = { ...deps }
    const prompts = []
    let compact = false, fail = false
    deps.loadMemory = async () => '- likes tea'
    deps.createRunner = options => ({ open: async () => ({ sessionId: 's', resumed: !!options.sessionId }), prompt: async text => { prompts.push(text); if (compact) options.onCompaction(); return { stopReason: fail ? 'cancelled' : 'end_turn' } }, dispose: async () => {} })
    const registry = { registerLoop: () => {}, unregisterLoop: () => {}, consumePendingStop: () => false, isChatCancelled: () => false }
    let turn = 0
    const start = () => runExternalMember({ run: { agentId: 'a', agentName: 'A', external: { backend }, roster: [], externalMemory: true, sendAgentDefinition: false, messages: [{ role: 'user', content: 'hello', _messageId: `m${++turn}` }] }, chatId: 'c', chatMeta: { chatWorkingPath: dir }, config: {}, dataDir: dir, emit: () => {}, registry })
    try {
      await start(); await start()
      expect(prompts[0]).toContain('FILE PLACEMENT:')
      expect(prompts[1]).not.toContain('FILE PLACEMENT:')
      compact = true; await start(); compact = false; await start()
      expect(prompts[3]).toContain('FILE PLACEMENT:')
      expect(prompts[3]).toContain('likes tea')
      fail = true; await start(); fail = false; await start()
      expect(prompts[5]).toContain('FILE PLACEMENT:')
      expect(prompts[5]).toContain('likes tea')
    } finally { Object.assign(deps, original); fs.rmSync(dir, { recursive: true, force: true }) }
  })
  it('recognizes a new replayed compaction without resending for old replay events', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clankit-replay-'))
    const original = { ...deps }, prompts = []
    let replay = 'old'
    deps.loadMemory = async () => '- likes tea'
    deps.createRunner = options => ({ open: async () => { if (options.sessionId) options.onCompaction({ replay: true, compactionId: replay }); return { sessionId: 's', resumed: !!options.sessionId } }, prompt: async text => { prompts.push(text); return { stopReason: 'end_turn' } }, dispose: async () => {} })
    const registry = { registerLoop: () => {}, unregisterLoop: () => {}, consumePendingStop: () => false, isChatCancelled: () => false }
    let turn = 0
    const start = () => runExternalMember({ run: { agentId: 'a', agentName: 'A', external: { backend: 'codex' }, roster: [], externalMemory: true, sendAgentDefinition: false, messages: [{ role: 'user', content: 'hello', _messageId: `m${++turn}` }] }, chatId: 'c', chatMeta: { chatWorkingPath: dir }, config: {}, dataDir: dir, emit: () => {}, registry })
    try {
      await start(); await start(); await start()
      expect(prompts[1]).toContain('FILE PLACEMENT:')
      expect(prompts[2]).not.toContain('FILE PLACEMENT:')
      replay = 'new'; await start()
      expect(prompts[3]).toContain('FILE PLACEMENT:')
      expect(prompts[3]).toContain('likes tea')
    } finally { Object.assign(deps, original); fs.rmSync(dir, { recursive: true, force: true }) }
  })
  it('removes empty memory sections and generated metadata without discarding facts', () => {
    const { cleanMemory } = require('../externalTurn')
    expect(cleanMemory('# Memory: A\n> Last updated: today\n\n## Identity\n- Type: user\n\n## Preferences\n')).toBeNull()
    expect(cleanMemory('# Memory: A\n> Last updated: today\n\n## Identity\n- Type: user\n\n## Preferences\n- likes tea')).toContain('- likes tea')
  })
  it('distinguishes an unavailable memory read from a confirmed clear', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clankit-memory-clear-'))
    const original = { ...deps }
    const prompts = []
    let memory = '- likes tea'
    deps.loadMemory = async () => { if (memory === 'error') throw new Error('unavailable'); return memory }
    deps.createRunner = options => ({ open: async () => ({ sessionId: 's', resumed: !!options.sessionId }), prompt: async text => { prompts.push(text); return { stopReason: 'end_turn' } }, dispose: async () => {} })
    const registry = { registerLoop: () => {}, unregisterLoop: () => {}, consumePendingStop: () => false, isChatCancelled: () => false }
    let turn = 0
    const start = () => runExternalMember({ run: { agentId: 'a', agentName: 'A', external: { backend: 'codex' }, roster: [], externalMemory: true, messages: [{ role: 'user', content: 'hello', _messageId: `m${++turn}` }] }, chatId: 'c', chatMeta: { chatWorkingPath: dir }, config: {}, dataDir: dir, emit: () => {}, registry })
    try {
      await start()
      memory = 'error'; await start()
      expect(prompts[1]).not.toContain('cleared')
      memory = null; await start()
      expect(prompts[2]).toContain('ClanKit memory has been cleared')
      await start()
      expect(prompts[3]).not.toContain('ClanKit memory has been cleared')
    } finally { Object.assign(deps, original); fs.rmSync(dir, { recursive: true, force: true }) }
  })
  it('follows the tool permissions and says why a session was not continued', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clankit-resume-'))
    const original = { ...deps }
    const options = []
    const chunks = []
    deps.loadMemory = async () => null
    deps.createRunner = received => {
      options.push(received)
      return { open: async () => ({ sessionId: 's', resumed: false, ...(received.sessionId ? { resumeError: 'Session not found' } : {}) }), prompt: async () => ({ stopReason: 'end_turn' }), dispose: async () => {} }
    }
    const registry = { registerLoop: () => {}, unregisterLoop: () => {}, consumePendingStop: () => false, isChatCancelled: () => false }
    const start = id => runExternalMember({
      run: { agentId: 'a', agentName: 'A', external: { backend: 'codex' }, roster: [], messages: [{ role: 'user', content: 'hello', _messageId: id }] },
      chatId: 'c', chatMeta: { chatWorkingPath: dir }, config: {}, dataDir: dir, emit: chunk => chunks.push(chunk), registry,
    })
    try {
      await start('1')
      await start('2')
      expect(options[0].followNativeMode).toBe(true)
      expect(chunks).toContainEqual(expect.objectContaining({ type: 'external_session_notice', kind: 'rebuilt', detail: 'Session not found' }))
    } finally {
      Object.assign(deps, original)
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
  it('a turn that ends late leaves its successor registered', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clankit-overlap-'))
    const original = deps.createRunner
    const turns = []
    deps.createRunner = () => {
      const turn = { steer: vi.fn().mockResolvedValue({ outcome: 'injected' }), supportsSteering: true, open: async () => ({ sessionId: 's', resumed: false }), dispose: async () => {} }
      turn.prompt = () => new Promise(resolve => { turn.end = () => resolve({ stopReason: 'cancelled' }) })
      turns.push(turn)
      return turn
    }
    const registered = new Map()
    const registry = { registerLoop: (k, v) => registered.set(k, v), unregisterLoop: k => registered.delete(k), consumePendingStop: () => false, isChatCancelled: () => false }
    const start = () => runExternalMember({
      run: { agentId: 'a', agentName: 'A', external: { backend: 'codex' }, roster: [], messages: [{ role: 'user', content: 'go', _messageId: 'm' }] },
      chatId: 'c', chatMeta: { chatWorkingPath: dir }, config: {}, dataDir: dir, emit: () => {}, registry,
    })
    try {
      const first = start()
      await vi.waitFor(() => expect(turns[0]?.end).toBeTypeOf('function'))
      const second = start()
      await vi.waitFor(() => expect(turns[1]?.end).toBeTypeOf('function'))
      turns[0].end()
      await first
      expect(registered.get('c:a')).toBe(turns[1])
      await expect(steerMember({ chatId: 'c', agentId: 'a', messageId: 'n', text: 'x' })).resolves.toMatchObject({ success: true })
      turns[1].end()
      await second
      expect(registered.size).toBe(0)
    } finally {
      deps.createRunner = original
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})


describe('evaluation external sessions', () => {
  it.each(['codex', 'claude-code'])('replays history without storing a resumable %s session', async backend => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clank-eval-session-'))
    const original = deps.createRunner
    const runners = []
    deps.createRunner = vi.fn(options => {
      const runner = { options, supportsSteering: false, open: vi.fn().mockResolvedValue({ sessionId: 'ephemeral-id', resumed: false }), prompt: vi.fn().mockResolvedValue({ stopReason: 'end_turn' }), dispose: vi.fn().mockResolvedValue() }
      runners.push(runner)
      return runner
    })
    const run = { agentId: 'a', agentName: 'A', external: { backend }, roster: [], messages: [{ role: 'user', content: 'first question', _messageId: 'one' }] }
    const args = { run, chatId: 'c', chatMeta: { chatWorkingPath: dir }, config: { _externalSessionPurpose: 'evaluation' }, dataDir: dir, emit: vi.fn(), registry: { registerLoop: vi.fn(), unregisterLoop: vi.fn(), consumePendingStop: () => false, isChatCancelled: () => false } }
    try {
      expect((await runExternalMember(args)).success).toBe(true)
      run.messages.push({ role: 'assistant', content: 'first answer', agentId: 'a' }, { role: 'user', content: 'second question', _messageId: 'two' })
      expect((await runExternalMember(args)).success).toBe(true)
      expect(runners[1].options).toMatchObject({ sessionPersistence: 'ephemeral', sessionId: null })
      expect(runners[1].prompt.mock.calls[0][0]).toContain('first question')
      expect(runners[1].prompt.mock.calls[0][0]).toContain('first answer')
      expect(createSessionStore(dir).get('c', 'a')).toBeNull()
    } finally { deps.createRunner = original; fs.rmSync(dir, { recursive: true, force: true }) }
  })
})

describe('external file placement', () => {
  it.each(['codex', 'claude-code'])('sends shared current rules to %s on new and resumed turns', async backend => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clank-placement-'))
    const original = deps.createRunner
    const runner = { open: vi.fn().mockResolvedValueOnce({ sessionId: 's', resumed: false }).mockResolvedValueOnce({ sessionId: 's', resumed: true }), prompt: vi.fn().mockResolvedValue({ stopReason: 'end_turn' }), dispose: vi.fn().mockResolvedValue() }
    deps.createRunner = () => runner
    const config = { artifactPath: path.join(dir, 'artifacts'), DoCPath: path.join(dir, 'docs') }
    const chatMeta = { chatWorkingPath: dir, aiDocEnabled: true }
    const run = { agentId: 'a', agentName: 'A', external: { backend }, roster: [], messages: [{ role: 'user', content: 'make a document', _messageId: 'm1' }] }
    const args = { run, chatId: 'c', chatMeta, config, dataDir: dir, emit: vi.fn(), registry: { registerLoop: vi.fn(), unregisterLoop: vi.fn(), consumePendingStop: () => false, isChatCancelled: () => false } }
    try {
      expect((await runExternalMember(args)).success).toBe(true)
      const first = runner.prompt.mock.calls[0][0]
      const { buildFilePlacement } = require('../../agent/filePlacement')
      expect(first).toContain(buildFilePlacement({ ...config, dataPath: dir, aiDocEnabled: true }))
      expect(first).toContain(path.join(dir, 'docs', 'general'))
      expect(first).toContain('NEVER write into kb_source/ or wiki/')
      config.artifactPath = path.join(dir, 'new-artifacts')
      chatMeta.aiDocEnabled = false
      run.messages.push({ role: 'user', content: 'continue', _messageId: 'm2' })
      expect((await runExternalMember(args)).success).toBe(true)
      const second = runner.prompt.mock.calls[1][0]
      expect(second).toContain(buildFilePlacement({ ...config, dataPath: dir, aiDocEnabled: false }))
      expect(second).toContain(config.artifactPath)
      expect(second).not.toContain('AI DOC PATH')
    } finally { deps.createRunner = original; fs.rmSync(dir, { recursive: true, force: true }) }
  })
})
