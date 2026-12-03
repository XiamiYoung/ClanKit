// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { reactive } from 'vue'

const chats = reactive({ chats: [] })
vi.mock('../../stores/chats', () => ({ useChatsStore: () => chats }))
vi.mock('../../stores/agents', () => ({ useAgentsStore: () => ({ getAgentById: id => ({ id, name: { x: 'Cody', y: 'Clara', z: 'Zed' }[id] }) }) }))
vi.mock('../../i18n/useI18n', () => ({ useI18n: () => ({ t: key => key }) }))

import { useFollowUps } from '../useFollowUps'

function setup({ replying = ['x'], steerable = replying, group = ['x', 'y'] } = {}) {
  chats.chats = [{ id: 'c', isRunning: true, groupAgentIds: group, messages: replying.map(id => ({ id: 'a-' + id, role: 'assistant', streaming: true, agentId: id })) }]
  const steerableKeys = reactive(new Set(steerable.map(id => 'c:' + id)))
  const send = vi.fn()
  const restore = vi.fn()
  const api = useFollowUps({ steerableKeys, send, restore })
  const view = () => api.view('c')
  return { api, view, send, restore, steerableKeys, chat: chats.chats[0] }
}
const draft = text => ({ text, attachments: [], longBlobs: {} })
const texts = list => list.map(entry => entry.text)
const sent = () => window.electronAPI.steerAgent.mock.calls.map(call => [call[0].agentId, call[0].text])
const finish = chat => { chat.isRunning = false; chat.messages.forEach(m => { m.streaming = false }) }

describe('messages sent while a reply is running', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    window.electronAPI = { steerAgent: vi.fn().mockResolvedValue({ success: true }) }
  })
  afterEach(() => vi.useRealTimers())

  it('steers after the countdown', async () => {
    const { api, view } = setup()
    api.submit('c', draft('one file only'))
    expect(view().countdown).toMatchObject({ text: 'one file only', remaining: 5, choosing: false })
    await vi.advanceTimersByTimeAsync(4000)
    expect(window.electronAPI.steerAgent).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1000)
    expect(sent()).toEqual([['x', 'one file only']])
    expect(view().countdown).toBeNull()
    expect(texts(view().pending)).toEqual(['one file only'])
  })

  it('hands the message to the chat once the member has read it', async () => {
    const { api, view } = setup()
    api.submit('c', draft('hi'))
    const id = view().countdown.id
    await api.steer('c', id)
    expect(api.takeApplied('c', 'x', [id])).toMatchObject({ matched: true, items: [{ id, text: 'hi' }] })
    expect(view().pending).toEqual([])
    expect(api.takeApplied('c', 'x', [id])).toEqual({ matched: false, items: [] })
  })

  it('queues on request and sends one message per finished turn', async () => {
    const { api, view, send, chat } = setup()
    api.submit('c', draft('first'))
    api.queue('c', view().countdown.id)
    api.submit('c', draft('second'))
    api.queue('c', view().countdown.id)
    expect(texts(view().queue)).toEqual(['first', 'second'])
    expect(send).not.toHaveBeenCalled()
    finish(chat)
    api.onTurnEnd('c')
    expect(send).toHaveBeenCalledOnce()
    expect(send.mock.calls[0][0]).toMatchObject({ chatId: 'c', text: 'first' })
    expect(texts(view().queue)).toEqual(['second'])
  })

  it('steers the waiting message when another one follows', async () => {
    const { api, view } = setup()
    api.submit('c', draft('first'))
    api.submit('c', draft('second'))
    await vi.advanceTimersByTimeAsync(0)
    expect(sent()).toEqual([['x', 'first']])
    expect(view().countdown.text).toBe('second')
  })

  it('sends as a new turn when the reply ends during the countdown', () => {
    const { api, view, send, chat } = setup()
    api.submit('c', draft('after'))
    finish(chat)
    api.onTurnEnd('c')
    expect(send.mock.calls[0][0]).toMatchObject({ text: 'after' })
    expect(view().countdown).toBeNull()
    expect(window.electronAPI.steerAgent).not.toHaveBeenCalled()
  })

  it('asks which member when several reply and none is named', async () => {
    const { api, view } = setup({ replying: ['x', 'y'] })
    api.submit('c', draft('stop that'))
    expect(view().countdown).toMatchObject({ choosing: true, remaining: null })
    await vi.advanceTimersByTimeAsync(10000)
    expect(window.electronAPI.steerAgent).not.toHaveBeenCalled()
    await api.steer('c', view().countdown.id, ['y'])
    expect(sent()).toEqual([['y', 'stop that']])
  })

  it.each([
    ['one named member', '@Clara fix it', ['y']],
    ['every named member', '@Cody @Clara fix it', ['x', 'y']],
    ['everyone', '@all fix it', ['x', 'y']],
  ])('steers %s', async (_name, text, expected) => {
    const { api } = setup({ replying: ['x', 'y'] })
    api.submit('c', draft(text))
    await vi.advanceTimersByTimeAsync(5000)
    expect(sent().map(entry => entry[0]).sort()).toEqual(expected)
  })

  it.each([['@Clara review it'], ['@Cody @Clara review it']])('queues %s while a named member is not replying', text => {
    const { api, view } = setup({ replying: ['x'] })
    api.submit('c', draft(text))
    expect(view().countdown).toBeNull()
    expect(texts(view().queue)).toEqual([text])
    expect(api.canSteer('c', view().queue[0])).toBe(false)
  })

  it('queues the message when the member does not accept it', async () => {
    window.electronAPI.steerAgent.mockResolvedValue({ success: false, error: 'finished' })
    const { api, view } = setup()
    api.submit('c', draft('late'))
    await vi.advanceTimersByTimeAsync(5000)
    expect(texts(view().queue)).toEqual(['late'])
    expect(view().pending).toEqual([])
    expect(api.notice.value).toBe('chats.steerUnavailable')
  })

  it('queues for a member that cannot be steered', async () => {
    const { api, view } = setup({ steerable: [] })
    api.submit('c', draft('hello'))
    await vi.advanceTimersByTimeAsync(5000)
    expect(window.electronAPI.steerAgent).not.toHaveBeenCalled()
    expect(texts(view().queue)).toEqual(['hello'])
  })

  it('queues a message the member ended without reading', async () => {
    const { api, view } = setup()
    api.submit('c', draft('unread'))
    await vi.advanceTimersByTimeAsync(5000)
    api.onAgentEnd('c', 'x')
    expect(texts(view().queue)).toEqual(['unread'])
    expect(view().pending).toEqual([])
  })

  it('returns the countdown message on cancel and leaves the queue', () => {
    const { api, view, restore } = setup()
    expect(api.cancel('c')).toBe(false)
    api.submit('c', draft('oops'))
    expect(api.cancel('c')).toBe(true)
    expect(restore).toHaveBeenCalledWith('c', [expect.objectContaining({ text: 'oops' })])
    expect(view().countdown).toBeNull()
  })

  it('returns everything unread in the order it was sent', async () => {
    const { api, view, restore } = setup()
    api.submit('c', draft('one'))
    api.queue('c', view().countdown.id)
    api.submit('c', draft('two'))
    api.submit('c', draft('three'))
    await vi.advanceTimersByTimeAsync(0)
    api.recallAll('c')
    expect(texts(restore.mock.calls[0][1])).toEqual(['one', 'two', 'three'])
    expect(view()).toEqual({ countdown: null, pending: [], queue: [] })
    await vi.advanceTimersByTimeAsync(10000)
    expect(sent()).toEqual([['x', 'two']])
  })

  it('edits or removes a queued message', () => {
    const { api, view, restore } = setup()
    api.submit('c', draft('one'))
    api.queue('c', view().countdown.id)
    api.submit('c', draft('two'))
    api.queue('c', view().countdown.id)
    api.edit('c', view().queue[0].id)
    expect(texts(restore.mock.calls[0][1])).toEqual(['one'])
    api.remove('c', view().queue[0].id)
    expect(view().queue).toEqual([])
  })

  it('sends long pasted text in full', async () => {
    const { api } = setup()
    api.submit('c', { text: 'see {{BLOB:ab-1}}', attachments: [{ type: 'text', name: 'f' }], longBlobs: { 'ab-1': 'the paste' } })
    await vi.advanceTimersByTimeAsync(5000)
    expect(window.electronAPI.steerAgent.mock.calls[0][0]).toMatchObject({ text: 'see the paste', attachments: [{ type: 'text', name: 'f' }] })
  })
})
