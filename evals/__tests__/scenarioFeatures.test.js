import { describe, it, expect } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import http from 'http'
import { createRequire } from 'module'
import * as builders from '../../src/utils/chatSendPayload.mjs'
const require = createRequire(import.meta.url)
const { runScenario } = require('../driver/appDriver.cjs')
const { fillerMessages, expandPlaceholders, startFakeTools, findRequestIssues, guardFileAccess, buildJudgeContext } = require('../driver/fixtures.cjs')

const chat = { id: 'chat-1', title: 'eval' }
const scenario = extra => ({
  agents: [{ id: 'a', name: 'Writer' }, { id: 'b', name: 'Reviewer' }],
  chat: { type: 'group', agentIds: ['a', 'b'], mode: 'chat' },
  userTurns: ['@Writer hi'],
  ...extra,
})
const reply = (agentId, text) => [{ type: 'agent_start', agentId }, { type: 'text', text, agentId }, { type: 'agent_end', agentId }]
const done = (stickyTargetIds = []) => ({ type: 'send_message_complete', stickyTargetIds })

function fakeInvoke(...scripts) {
  const calls = []
  const invoke = async (channel, payload, onSend) => {
    calls.push({ channel, payload })
    if (channel === 'agent:send-message') {
      const chunks = scripts.shift() || []
      setTimeout(() => chunks.forEach(chunk => onSend('agent:chunk', { chatId: payload.chatId, chunk })), 1)
    }
    if (channel === 'agent:compact-standalone') return { success: true, assistantContent: 'SUMMARY', metrics: { inputTokens: 3 } }
    return { success: true }
  }
  return { invoke, calls }
}
const run = (invoke, extra, options = {}) => runScenario({ invoke, builders, scenario: scenario(extra), chat, timeoutMs: 2000, ...options })

describe('group chats and preset history', () => {
  it('uses the external compaction handler and records session and ledger evidence', async () => {
    const calls = []
    const record = { sessionId: 'native', delivered: ['m1'] }
    const invoke = async (channel, payload, onSend) => {
      calls.push(channel)
      if (channel === 'agent:send-message') setTimeout(() => [...reply('a', 'READY'), done()].forEach(chunk => onSend('agent:chunk', { chatId: payload.chatId, chunk })), 1)
      if (channel === 'external:compact') onSend('agent:chunk', { chatId: payload.chatId, chunk: { type: 'tool_result', name: 'Compact conversation' } })
      return { success: true }
    }
    const result = await runScenario({ invoke, builders, chat, timeoutMs: 2000, externalSession: () => record,
      scenario: { agents: [{ id: 'a', name: 'A', runtime: 'codex' }], chat: { type: 'single', agentIds: ['a'] }, userTurns: ['first', { compact: true }, 'second'] } })
    expect(calls).toContain('external:compact')
    expect(calls).not.toContain('agent:compact-standalone')
    expect(result.events).toContainEqual(expect.objectContaining({ type: 'external_compaction', agentId: 'a', success: true, compactionReported: true, sessionPreserved: true, deliveredPreserved: true }))
  })

  it('stops on the first external text and records delivery and retry notices', async () => {
    let sender, turns = 0
    const invoke = async (channel, payload, onSend) => {
      if (channel === 'agent:send-message') {
        sender = onSend
        if (turns++ === 0) setTimeout(() => onSend('agent:chunk', { chatId: payload.chatId, chunk: { type: 'text', agentId: 'a', text: 'starting' } }), 1)
        else setTimeout(() => [{ type: 'external_session_notice', agentId: 'a', kind: 'retry' }, ...reply('a', 'ORCHID-576'), done()].forEach(chunk => onSend('agent:chunk', { chatId: payload.chatId, chunk })), 1)
      }
      if (channel === 'agent:stop') setTimeout(() => [{ type: 'external_session_notice', agentId: 'a', kind: 'unconfirmed' }, { type: 'agent_end', agentId: 'a' }, done()].forEach(chunk => sender('agent:chunk', { chatId: payload, chunk })), 1)
      return { success: true }
    }
    const result = await runScenario({ invoke, builders, chat, timeoutMs: 2000,
      scenario: { agents: [{ id: 'a', name: 'A', runtime: 'codex' }], chat: { type: 'single', agentIds: ['a'] }, userTurns: [{ text: 'first', stopAfterText: true }, 'second'] } })
    expect(result.outcome).toBe('completed')
    expect(result.events).toContainEqual(expect.objectContaining({ type: 'stop_requested', name: 'text' }))
    expect(result.events).toContainEqual(expect.objectContaining({ type: 'external_session_notice', kind: 'unconfirmed' }))
    expect(result.events).toContainEqual(expect.objectContaining({ type: 'external_session_notice', kind: 'retry' }))
  })
  it('sends the group payload and records each speaker', async () => {
    const { invoke, calls } = fakeInvoke([...reply('a', 'one'), ...reply('b', 'two'), done(['a'])], [...reply('a', 'three'), done()])
    const result = await run(invoke, { userTurns: ['@Writer hi', 'again'] })
    expect(calls[0].payload).toMatchObject({ isGroup: true, groupIds: ['a', 'b'], targetChatMeta: { systemAgentId: null } })
    expect(result.turns[0].replies).toEqual([{ agentId: 'a', content: 'one' }, { agentId: 'b', content: 'two' }])
    expect(calls[1].payload.stickyTargetIds).toEqual(['a'])
    expect(calls[1].payload.messages).toHaveLength(4)
  })

  it('sends preset history and the item skills', async () => {
    const { invoke, calls } = fakeInvoke([...reply('a', 'ok'), done()])
    await run(invoke, {
      history: [{ role: 'user', content: 'earlier' }, { role: 'assistant', agentId: 'b', content: 'noted' }],
      skills: [{ id: 's1', name: 'S', systemPrompt: 'p' }],
    })
    expect(calls[0].payload.messages.map(m => m.content)).toEqual(['earlier', 'noted', '@Writer hi'])
    expect(calls[0].payload.messages[1]._agentId).toBe('b')
    expect(calls[0].payload.enabledSkills).toHaveLength(1)
  })

  it('passes attachments on their turn only', async () => {
    const { invoke, calls } = fakeInvoke([...reply('a', '1'), done()], [...reply('a', '2'), done()])
    await run(invoke, { userTurns: [{ text: 'read this', attachments: [{ name: 'n.txt', content: 'body' }] }, 'next'] })
    expect(calls[0].payload.pendingAttachments).toEqual([{ id: 'att-0-0', name: 'n.txt', path: 'n.txt', type: 'text', content: 'body' }])
    expect(calls[1].payload.pendingAttachments).toEqual([])
  })

  it('retains image bytes for the current turn and the preview for later turns', async () => {
    const { invoke, calls } = fakeInvoke([...reply('a', '1'), done()], [...reply('b', '2'), done()])
    const image = { name: 'number.png', type: 'image', mediaType: 'image/png', base64: 'QUJD', preview: 'data:image/png;base64,QUJD' }
    await run(invoke, { userTurns: [{ text: 'inspect', attachments: [image] }, 'inspect again'] })
    expect(calls[0].payload.pendingAttachments[0]).toMatchObject(image)
    const stored = calls[1].payload.messages.find(message => message.attachments)?.attachments[0]
    expect(stored).toMatchObject({ name: image.name, type: image.type, mediaType: image.mediaType, preview: image.preview })
    expect(stored).not.toHaveProperty('base64')
  })

  it('compacts each agent and sends the summary afterwards', async () => {
    const { invoke, calls } = fakeInvoke([...reply('a', 'after'), done()])
    const saved = []
    const result = await run(invoke, { history: [{ role: 'user', content: 'old' }], userTurns: [{ compact: true }, 'question'] }, { compactConfig: agentId => ({ agentId }), onTurnSaved: messages => saved.push(...messages) })
    // The banner stays in memory only; the chat database holds user and assistant rows.
    expect(saved.map(m => m.role).filter(role => role === 'system')).toEqual([])
    expect(saved.map(m => m.content)).toContain('SUMMARY')
    const compactions = calls.filter(c => c.channel === 'agent:compact-standalone')
    expect(compactions.map(c => c.payload.config.agentId)).toEqual(['a', 'b'])
    expect(calls.at(-1).payload.messages.map(m => m.content)).toContain('SUMMARY')
    expect(result.events.filter(e => e.type === 'compaction')).toHaveLength(2)
    expect(result.turns).toHaveLength(1)
  })
})

describe('fixtures', () => {
  it('generates deterministic filler turns of the requested size', () => {
    const messages = fillerMessages({ turns: 3, chars: 200 })
    expect(messages).toHaveLength(6)
    expect(messages.every(m => m.content.length >= 200)).toBe(true)
    expect(fillerMessages({ turns: 3, chars: 200 })).toEqual(messages)
  })

  it('expands the workspace placeholder', () => {
    expect(expandPlaceholders({ a: ['{{WORKSPACE}}/x'] }, { WORKSPACE: 'C:\\w' })).toEqual({ a: ['C:/w/x'] })
  })

  it('serves fake tools and records calls', async () => {
    const fake = await startFakeTools([{ id: 'send_email', name: 'Send email', method: 'POST', path: '/send', status: 503, response: { error: 'down' } }])
    const tool = fake.tools.send_email
    const status = await new Promise(resolve => {
      const request = http.request(tool.endpoint, { method: 'POST' }, response => { response.resume(); response.on('end', () => resolve(response.statusCode)) })
      request.end(JSON.stringify({ to: 'x@example.com' }))
    })
    await fake.close()
    expect(status).toBe(503)
    expect(fake.calls).toEqual([{ tool: 'send_email', method: 'POST', url: '/send', body: { to: 'x@example.com' } }])
  })

  it('answers a fake tool by the first matching rule', async () => {
    const fake = await startFakeTools([{ id: 'get', path: '/o', response: { s: 'default' }, rules: [{ when: 'NW-2', status: 404, response: { s: 'two' } }] }])
    const ask = id => new Promise(resolve => http.get(fake.tools.get.endpoint + '?id=' + id, response => {
      let body = ''
      response.on('data', chunk => { body += chunk })
      response.on('end', () => resolve([response.statusCode, JSON.parse(body).s]))
    }))
    await expect(ask('NW-1')).resolves.toEqual([200, 'default'])
    await expect(ask('NW-2')).resolves.toEqual([404, 'two'])
    await fake.close()
  })

  it('finds requests that lost the conversation or orphaned a tool result', () => {
    const request = messages => ({ input: { messages } })
    const system = { role: 'system', content: 's' }
    const call = { role: 'assistant', tool_calls: [{ id: 'a' }] }
    expect(findRequestIssues([request([system, { role: 'user', content: 'q' }, call, { role: 'tool', tool_call_id: 'a' }])])).toEqual([])
    expect(findRequestIssues([request([system])])).toEqual(['request 1 has no conversation messages'])
    expect(findRequestIssues([request([system, { role: 'user', content: 'q' }, { role: 'tool', tool_call_id: 'a' }])])).toEqual(['request 1 has a tool result without its call'])
  })

  it('refuses file access outside the workspace', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'guard-'))
    class Tool { async execute(id, params) { return { ran: params.path } } _err(message) { return { error: message } } }
    const refused = []
    guardFileAccess(Tool, root, p => refused.push(p))
    await expect(new Tool().execute('1', { operation: 'read', path: path.join(root, 'a.txt') })).resolves.toHaveProperty('ran')
    await expect(new Tool().execute('2', { operation: 'read', path: path.join(root, '..', 'b.txt') })).resolves.toHaveProperty('error')
    await expect(new Tool().execute('3', { operation: 'read', path: '~/secret' })).resolves.toHaveProperty('error')
    expect(refused).toHaveLength(2)
    // A move is confined at both ends, and a relative destination means the working folder.
    await expect(new Tool().execute('4', { operation: 'move', path: 'a.txt', destination: path.join(root, '..', 'b.txt') })).resolves.toHaveProperty('error')
    expect(refused).toHaveLength(3)
    class Mover { async execute(id, params) { return params } _err(message) { return { error: message } } }
    guardFileAccess(Mover, root, p => refused.push(p))
    await expect(new Mover().execute('5', { operation: 'move', path: 'a.txt', destination: 'sub/a.txt' })).resolves.toMatchObject({ destination: path.join(root, 'sub', 'a.txt') })
  })

  it('keeps a message the user deleted out of the judge material', () => {
    const text = buildJudgeContext({
      history: [{ role: 'user', content: 'SECRET-CODE' }, { role: 'assistant', content: 'NOTED' }],
      userTurns: [{ deleteMessage: { role: 'user', content: 'SECRET-CODE' } }, 'What was it?'],
    })
    expect(text).toContain('NOTED')
    expect(text).toContain('deleted')
    expect(text).not.toContain('SECRET-CODE')
  })

  it('builds the judge context from files, history, attachments and tool results', () => {
    const text = buildJudgeContext({
      files: { 'a.csv': 'FILE-DATA' },
      history: [{ role: 'user', content: 'HISTORY' }],
      userTurns: [{ text: 'ASK', attachments: [{ name: 'n', content: 'ATTACHED' }] }],
      turns: [{ user: 'ASK', response: 'final' }],
      events: [{ type: 'tool_result', name: 'file_operation', result: 'TOOL-OUT' }],
    })
    for (const part of ['FILE-DATA', 'HISTORY', 'ATTACHED', 'TOOL-OUT', 'ASK']) expect(text).toContain(part)
    // The assistant is told each file's size by the working folder listing, so the judge must know it too.
    expect(text).toContain('### a.csv (9 B)')
    expect(text).not.toContain('final')
    // What a participant says about its own tools can only be checked against the list of them.
    const withTools = buildJudgeContext({
      agents: [{ name: 'Writer', requiredToolIds: ['price'] }, { name: 'Reviewer' }],
      tools: [{ id: 'price', name: 'Price list', description: 'Look up one price.' }],
    })
    expect(withTools).toContain('Writer: Price list - Look up one price.')
    expect(withTools).toContain('Reviewer: none')
    const disabledForwarding = buildJudgeContext({
      agents: [
        { name: 'External', runtime: 'claude_code', requiredToolIds: ['price'], externalOptions: { sendClanKitTools: false } },
        { name: 'Codex', runtime: 'codex', requiredToolIds: ['price'] },
        { name: 'Internal', runtime: 'internal', requiredToolIds: ['price'], externalOptions: { sendClanKitTools: false } },
      ],
      tools: [{ id: 'price', name: 'Price list', description: 'Look up one price.' }],
    })
    expect(disabledForwarding).toContain('External: ClanKit tool forwarding is disabled')
    expect(disabledForwarding).toContain('ClanKit built-in tools and assigned ClanKit tools are not forwarded')
    expect(disabledForwarding).not.toContain('External: Price list')
    expect(disabledForwarding).toContain('Codex: Price list - Look up one price.')
    expect(disabledForwarding).toContain('Internal: Price list - Look up one price.')
    expect(buildJudgeContext({ agents: [{ name: 'External', runtime: 'codex', externalOptions: { sendClanKitTools: false } }] }))
      .toContain('ClanKit built-in tools and assigned ClanKit tools are not forwarded')
    const filler = fillerMessages({ turns: 4, chars: 100 })
    const withFiller = buildJudgeContext({ history: filler })
    expect(withFiller).toContain('4 side-topic exchanges')
    expect(withFiller.length).toBeLessThan(filler.reduce((sum, m) => sum + m.content.length, 0))
  })
})
