import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  voice: { activeChatId: 'chat-a', activeAgentId: 'agent-a', isCallActive: false, startCall: vi.fn(), endCall: vi.fn() },
  config: { config: { voiceCall: { mode: 'local' } } },
  agents: { getAgentById: vi.fn(), defaultSystemAgent: null, defaultUserAgent: null },
  chats: { chats: [], ensureMessages: vi.fn() },
}))
vi.mock('../../stores/voice', () => ({ useVoiceStore: () => state.voice }))
vi.mock('../../stores/config', () => ({ useConfigStore: () => state.config }))
vi.mock('../../stores/agents', () => ({ useAgentsStore: () => state.agents }))
vi.mock('../../stores/chats', () => ({ useChatsStore: () => state.chats }))
vi.mock('../../i18n/useI18n', () => ({ useI18n: () => ({ t: key => key }) }))

import { useVoiceRecording } from '../useVoiceRecording'

describe('chat voice overrides', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    state.chats.chats = [{ id: 'chat-a', systemAgentId: 'agent-a', messages: [], agentOverrides: { 'agent-a': { providerId: 'p2', modelId: 'm2', voiceId: 'voice-b' } } }]
    state.agents.getAgentById.mockReturnValue({ id: 'agent-a', providerId: 'p1', modelId: 'm1', voiceId: 'voice-a' })
    state.voice.activeChatId = 'chat-a'
    state.voice.activeAgentId = 'agent-a'
    state.voice.isCallActive = false
    globalThis.window = { electronAPI: { voice: { localTts: vi.fn().mockResolvedValue({ success: false }), localCheckEnv: vi.fn().mockResolvedValue({ ready: true }), start: vi.fn().mockResolvedValue({ success: false }) } } }
  })

  it('uses the active chat voice for speech, including an explicitly cleared voice', async () => {
    const recording = useVoiceRecording()
    await recording.speakText('Hello')
    expect(window.electronAPI.voice.localTts).toHaveBeenLastCalledWith(expect.objectContaining({ voice: 'voice-b' }))
    state.chats.chats[0].agentOverrides['agent-a'].voiceId = null
    await recording.speakText('Again')
    expect(window.electronAPI.voice.localTts).toHaveBeenLastCalledWith(expect.objectContaining({ voice: 'zh-CN-XiaoxiaoNeural' }))
  })

  it('starts the voice session with the current chat model', async () => {
    await useVoiceRecording().handleStartCall('chat-a')
    expect(window.electronAPI.voice.start).toHaveBeenCalledWith(expect.objectContaining({ voiceConfig: { provider: 'p2', model: 'm2' } }))
  })
})
