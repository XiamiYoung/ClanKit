// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
const require = createRequire(import.meta.url)
const { buildExternalInput, runExternalMember, steerMember, deps } = require('../externalTurn')
const { createSessionStore } = require('../../agent/external/sessionStore')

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
