// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'

vi.mock('../agents', () => ({ useAgentsStore: () => ({ agents: [], getAgentById: () => null, defaultUserAgent: null, defaultSystemAgent: { id: 'x' } }) }))
vi.mock('../skills', () => ({ useSkillsStore: () => ({ allSkillObjects: [] }) }))

import { useChatsStore } from '../chats'

describe('sending from the mini bar', () => {
  it('carries what an external member needs', async () => {
    setActivePinia(createPinia())
    const sendMessage = vi.fn().mockResolvedValue({})
    window.electronAPI = { sendMessage }
    const store = useChatsStore()
    store.chats.push({ id: 'c', title: 'T', messages: [], mode: 'chat', workingPath: 'C:/work', systemAgentId: 'x' })
    await store.sendMinibarMessage('hello', 'c')
    const sent = sendMessage.mock.calls[0][0]
    expect(sent.targetChatMeta.externalWorkingPath).toBe('C:/work')
    expect(sent.messages.at(-1)._messageId).toBe(store.chats[0].messages.at(-1).id)
  })
})
