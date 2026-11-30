// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { reactive, ref } from 'vue'

const chats = { activeChatId: 'c', chats: [{ id: 'c', groupAgentIds: ['x', 'y'] }], addMessage: vi.fn() }
vi.mock('../../stores/chats', () => ({ useChatsStore: () => chats }))
vi.mock('../../stores/agents', () => ({ useAgentsStore: () => ({ getAgentById: id => ({ id, name: { x: 'Cody', y: 'Clara' }[id] }) }) }))
vi.mock('../../i18n/useI18n', () => ({ useI18n: () => ({ t: key => key }) }))

import { useSteering } from '../useSteering'

function setup(keys = []) {
  const steerableKeys = reactive(new Set(keys))
  const activeRunning = ref(true)
  const inputText = ref('also check tests')
  const api = useSteering({ steerableKeys, activeRunning, inputText })
  return { ...api, steerableKeys, activeRunning, inputText }
}

describe('steering a running reply', () => {
  beforeEach(() => {
    chats.addMessage.mockClear()
    window.electronAPI = { steerAgent: vi.fn().mockResolvedValue({ success: true }) }
  })

  it('offers steering only while a capable external member runs', async () => {
    const idle = setup()
    expect(idle.canSteer.value).toBe(false)
    await expect(idle.trySteer('c', 'hi')).resolves.toBe(false)
    const other = setup(['elsewhere:x'])
    expect(other.canSteer.value).toBe(false)
    const capable = setup(['c:x'])
    expect(capable.canSteer.value).toBe(true)
    capable.activeRunning.value = false
    expect(capable.canSteer.value).toBe(false)
    expect(window.electronAPI.steerAgent).not.toHaveBeenCalled()
  })

  it('sends the message and records it', async () => {
    const { trySteer, inputText } = setup(['c:x'])
    await expect(trySteer('c', 'also check tests')).resolves.toBe(true)
    const sent = window.electronAPI.steerAgent.mock.calls[0][0]
    expect(sent).toMatchObject({ chatId: 'c', agentId: 'x', text: 'also check tests' })
    expect(chats.addMessage).toHaveBeenCalledWith('c', { id: sent.messageId, role: 'user', content: 'also check tests', steered: true })
    expect(inputText.value).toBe('')
  })

  it('keeps the draft when steering fails', async () => {
    window.electronAPI.steerAgent.mockResolvedValue({ success: false, error: 'The reply had already finished.' })
    const { trySteer, inputText, notice } = setup(['c:x'])
    await expect(trySteer('c', 'also check tests')).resolves.toBe(true)
    expect(inputText.value).toBe('also check tests')
    expect(notice.value).toBe('external.steerFailed')
    expect(chats.addMessage).not.toHaveBeenCalled()
  })

  it('needs a name when several members can be steered', async () => {
    const { trySteer, notice, inputText } = setup(['c:x', 'c:y'])
    await expect(trySteer('c', 'stop that')).resolves.toBe(true)
    expect(notice.value).toBe('external.steerChoose')
    expect(inputText.value).toBe('also check tests')
    await trySteer('c', '@Clara stop that')
    expect(window.electronAPI.steerAgent.mock.calls[0][0]).toMatchObject({ agentId: 'y' })
  })

  it('leaves a message for other members to the usual path', async () => {
    const { trySteer } = setup(['c:x'])
    await expect(trySteer('c', '@Clara stop that')).resolves.toBe(false)
  })
})
