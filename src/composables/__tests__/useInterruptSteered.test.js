// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'

const chats = { chats: [], deleteMessage: vi.fn() }
vi.mock('../../stores/chats', () => ({ useChatsStore: () => chats }))

import { useInterrupt } from '../useInterrupt'

describe('stopping with messages still waiting', () => {
  it('returns them after the recalled prompt', async () => {
    window.electronAPI = { stopAgent: vi.fn() }
    chats.chats = [{ id: 'c', isRunning: true, messages: [
      { id: 'u1', role: 'user', content: 'start' },
      { id: 'a1', role: 'assistant', content: '', streaming: true },
    ] }]
    const inputText = ref('')
    const followUps = { recallAll: vi.fn(() => { inputText.value += '\nqueued' }) }
    const { interrupt } = useInterrupt({
      chatId: 'c', inputText, attachments: ref([]), mentionInputRef: ref(null),
      collaborationCancelled: ref(false), isInCollaborationLoop: ref(false), runningAgentKeys: new Set(), followUps,
    })
    await interrupt()
    expect(followUps.recallAll).toHaveBeenCalledWith('c')
    expect(inputText.value).toBe('start\nqueued')
  })
})

describe('stopping a turn the user added to', () => {
  it('keeps both user messages and marks the reply', async () => {
    chats.deleteMessage.mockClear()
    window.electronAPI = { stopAgent: vi.fn() }
    chats.chats = [{ id: 'c', isRunning: true, messages: [
      { id: 'u1', role: 'user', content: 'start' },
      { id: 'a1', role: 'assistant', content: 'working', streaming: true },
      { id: 'u2', role: 'user', content: 'also this', steered: true },
    ] }]
    const inputText = ref('')
    const { interrupt } = useInterrupt({
      chatId: 'c', inputText, attachments: ref([]), mentionInputRef: ref(null),
      collaborationCancelled: ref(false), isInCollaborationLoop: ref(false), runningAgentKeys: new Set(),
    })
    await interrupt()
    expect(chats.deleteMessage).not.toHaveBeenCalled()
    expect(inputText.value).toBe('')
    expect(chats.chats[0].messages.map(m => m.id)).toEqual(['u1', 'a1', 'u2'])
    expect(chats.chats[0].messages[1].content).toContain('[Request interrupted by user.]')
  })
})
