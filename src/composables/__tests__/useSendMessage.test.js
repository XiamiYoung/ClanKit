import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref, reactive, computed, nextTick } from 'vue'
import { createPinia, setActivePinia } from 'pinia'

// ── Mock stores ────────────────────────────────────────────────────────────────

const mockChat = reactive({
  id: 'chat-1',
  title: 'Test Chat',
  isRunning: false,
  isThinking: false,
  isCallingTool: false,
  currentToolCall: null,
  messages: [],
  systemAgentId: 'agent1',
  userAgentId: null,
  groupAgentIds: [],
  permissionMode: 'inherit',
  chatAllowList: [],
  chatDangerOverrides: [],
  maxAgentRounds: 10,
  workingPath: null,
  mode: 'chat',
  contextMetrics: { inputTokens: 0 },
})

const mockChatsStore = {
  chats: [mockChat],
  activeChatId: 'chat-1',
  activeChat: mockChat,
  addMessage: vi.fn(async (chatId, msg) => {
    const chat = mockChatsStore.chats.find(c => c.id === chatId)
    if (chat) chat.messages.push({ id: msg.id || `msg-${Date.now()}`, ...msg })
  }),
  persist: vi.fn(async () => {}),
  deleteMessage: vi.fn(async (chatId, msgId) => {
    const chat = mockChatsStore.chats.find(c => c.id === chatId)
    if (chat?.messages) {
      const idx = chat.messages.findIndex(m => m.id === msgId)
      if (idx >= 0) chat.messages.splice(idx, 1)
    }
  }),
  setPlanState: vi.fn(),
  getPlanRunParams: vi.fn(() => null),
  markCompleted: vi.fn(),
}

const mockConfigStore = {
  config: { anthropic: {}, openrouter: {}, openai: {}, language: 'en' },
  language: 'en',
}

const mockAgentsStore = {
  getAgentById: vi.fn((id) => {
    if (id === 'agent1') return { id: 'agent1', name: 'Agent One', prompt: 'Test agent', providerId: 'anthropic', modelId: 'claude-3' }
    if (id === 'agent2') return { id: 'agent2', name: 'Agent Two', prompt: 'Test agent 2', providerId: 'anthropic', modelId: 'claude-3' }
    return null
  }),
  isAgentDeleted: vi.fn((id) => {
    if (!id) return false
    return id !== 'agent1' && id !== 'agent2' && id !== 'user1'
  }),
  defaultSystemAgent: { id: 'agent1', name: 'Agent One', prompt: 'Test agent', providerId: 'anthropic', modelId: 'claude-3' },
  defaultUserAgent: { id: 'user1', name: 'User' },
}

// ── Mock window.electronAPI ────────────────────────────────────────────────────

const mockElectronAPI = {
  sendMessage: vi.fn().mockResolvedValue({}),
  stopAgent: vi.fn().mockResolvedValue({}),
  runAgent: vi.fn().mockResolvedValue({ success: true }),
  compactContext: vi.fn().mockResolvedValue({}),
  compactContextStandalone: vi.fn().mockResolvedValue({ success: true, metrics: {} }),
  compactExternalMember: vi.fn().mockResolvedValue({ success: true }),
  claude: { loadContext: vi.fn().mockResolvedValue(null) },
}
vi.stubGlobal('window', { electronAPI: mockElectronAPI })

// ── Mock modules ───────────────────────────────────────────────────────────────

vi.mock('../../stores/chats', () => ({ useChatsStore: () => mockChatsStore }))
vi.mock('../../stores/config', () => ({ useConfigStore: () => mockConfigStore }))
vi.mock('../../stores/agents', () => ({ useAgentsStore: () => mockAgentsStore }))
vi.mock('../../stores/voice', () => ({ useVoiceStore: () => ({ isCallActive: false }) }))
vi.mock('../../i18n/useI18n', () => ({ useI18n: () => ({ t: (k) => k }) }))
vi.mock('../../utils/mentions', () => ({
  parseMentions: vi.fn(() => ({ mentions: [], mentionAll: false })),
}))
vi.mock('uuid', () => ({ v4: () => 'mock-uuid-' + Math.random().toString(36).slice(2, 8) }))

// ── Import after mocks ─────────────────────────────────────────────────────────

import { useSendMessage } from '../useSendMessage'

// ── Helper to instantiate composable ───────────────────────────────────────────

function createSendMessage(overrides = {}) {
  return useSendMessage({
    inputText: ref(''),
    attachments: ref([]),
    quotedMessage: ref(null),
    mentionInputRef: ref({ resetHeight: vi.fn(), focus: vi.fn() }),
    userScrolled: ref(false),
    scrollToBottom: vi.fn(),
    dbg: vi.fn(),
    getQuotedSenderName: vi.fn(() => 'User'),
    perChatStreamingMsgId: reactive(new Map()),
    perChatStreamingSegments: reactive(new Map()),
    collaborationCancelled: ref(false),
    isInCollaborationLoop: ref(false),
    runningAgentKeys: reactive(new Set()),
    streamingSeconds: ref(0),
    historyContextSources: reactive(new Map()),
    _clearHistoryCountdown: vi.fn(),
    applyProviderCredsToConfig: vi.fn(),
    _fireGroupAgentsDirect: vi.fn().mockResolvedValue(undefined),
    activeRunning: computed(() => mockChat.isRunning),
    activeSystemAgentIds: computed(() => ['agent1']),
    enabledSkillObjects: computed(() => []),
    stickyTarget: ref(null),
    programmaticScroll: { increment: vi.fn(), decrement: vi.fn() },
    ...overrides,
  })
}

// ── Tests ──────────────────────────────────────────────────────────────────────

describe('useSendMessage', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.clearAllMocks()

    // Reset mock chat state
    mockChat.isRunning = false
    mockChat.isThinking = false
    mockChat.isCallingTool = false
    mockChat.currentToolCall = null
    mockChat.messages = []
    mockChat.systemAgentId = 'agent1'
    mockChat.groupAgentIds = []

    mockChatsStore.activeChatId = 'chat-1'
    mockChatsStore.chats = [mockChat]
  })

  // ─── 1. Empty input rejected ──────────────────────────────────────────────

  it('returns early when input text is empty and no attachments', async () => {
    const inputText = ref('')
    const attachments = ref([])
    const dbg = vi.fn()
    const { sendMessage } = createSendMessage({ inputText, attachments, dbg })

    await sendMessage()

    expect(mockElectronAPI.sendMessage).not.toHaveBeenCalled()
    expect(dbg).toHaveBeenCalledWith(expect.stringContaining('nothing to send'), 'warn')
  })

  // ─── 2. Fire IPC when idle ────────────────────────────────────────────────

  it('calls window.electronAPI.sendMessage when chat is idle', async () => {
    const inputText = ref('Hello world')
    const { sendMessage } = createSendMessage({ inputText })

    await sendMessage()

    expect(mockElectronAPI.sendMessage).toHaveBeenCalledTimes(1)
    const callArg = mockElectronAPI.sendMessage.mock.calls[0][0]
    expect(callArg.chatId).toBe('chat-1')
    expect(callArg.text).toBe('Hello world')
    expect(callArg.isGroup).toBe(false)
  })

  // ─── 2b. Pre-response wavebar persists in group chat ──────────────────────
  // Regression: in group chat the green wavebar must persist between the user
  // bubble and the first agent_start (covers the resolveAddressees window).
  // Single chat clears the indicator immediately and replaces it with a
  // streaming bubble that has its own internal wavebar — different mechanism.

  it('group chat: isWaitingIndicator persists after sendMessage (until first agent_start)', async () => {
    mockChat.groupAgentIds = ['agent1', 'agent2']
    const inputText = ref('Hello group')
    const { sendMessage } = createSendMessage({
      inputText,
      activeSystemAgentIds: computed(() => ['agent1', 'agent2']),
    })
    await sendMessage()

    const callArg = mockElectronAPI.sendMessage.mock.calls[0][0]
    expect(callArg.isGroup).toBe(true)

    const indicators = mockChat.messages.filter(m => m.isWaitingIndicator)
    expect(indicators.length).toBe(1)
    expect(indicators[0].waitingState).toBe('running')
    expect(indicators[0].streaming).toBe(true)
  })

  // ─── 3. Hands the message over while a reply is running ───────────────────

  it('hands the message to the follow-up queue while the chat is running', async () => {
    mockChat.isRunning = true
    const inputText = ref('See {{BLOB:ab-1}}')
    const inputLongBlobs = ref({ 'ab-1': 'long paste' })
    const attachments = ref([{ id: 'a1', name: 'file.png' }])
    const quotedMessage = ref({ content: 'Earlier', role: 'assistant' })
    const followUps = { submit: vi.fn() }
    const { sendMessage } = createSendMessage({ inputText, inputLongBlobs, attachments, quotedMessage, followUps })

    await sendMessage()

    expect(mockElectronAPI.sendMessage).not.toHaveBeenCalled()
    expect(mockElectronAPI.stopAgent).not.toHaveBeenCalled()
    expect(followUps.submit).toHaveBeenCalledWith('chat-1', {
      text: '> **User:** Earlier\n\nSee {{BLOB:ab-1}}',
      attachments: [{ id: 'a1', name: 'file.png' }],
      longBlobs: { 'ab-1': 'long paste' },
    })
    expect(inputText.value).toBe('')
    expect(attachments.value).toEqual([])
    expect(quotedMessage.value).toBeNull()
  })

  it('sends a queued message to its own chat without touching the input', async () => {
    const other = reactive({ ...mockChat, id: 'chat-2', messages: [], isRunning: false })
    mockChatsStore.chats = [mockChat, other]
    const inputText = ref('draft')
    const sendContext = vi.fn(() => ({ agentIds: ['agent2'], enabledSkills: [], stickyTargetIds: [] }))
    const { sendQueued } = createSendMessage({ inputText, sendContext })

    await sendQueued({ chatId: 'chat-2', text: 'queued one', attachments: [], longBlobs: {} })

    expect(mockElectronAPI.sendMessage.mock.calls[0][0]).toMatchObject({ chatId: 'chat-2', text: 'queued one', groupIds: ['agent2'] })
    expect(sendContext).toHaveBeenCalledWith('chat-2')
    expect(other.messages.find(m => m.role === 'user').content).toBe('queued one')
    expect(mockChat.messages).toEqual([])
    expect(inputText.value).toBe('draft')
  })

  it('returns a queued message that can no longer be sent', async () => {
    const original = mockAgentsStore.isAgentDeleted
    mockAgentsStore.isAgentDeleted = vi.fn(() => true)
    const inputText = ref('')
    const { sendQueued } = createSendMessage({ inputText })
    await sendQueued({ chatId: 'chat-1', text: 'keep me', attachments: [], longBlobs: {} })
    expect(mockElectronAPI.sendMessage).not.toHaveBeenCalled()
    expect(inputText.value).toBe('keep me')
    mockAgentsStore.isAgentDeleted = original
  })

  it('returns messages to the input, or to the draft of another chat', () => {
    const inputText = ref('typed')
    const attachments = ref([])
    const inputLongBlobs = ref({})
    const { appendDraft, _restoreDraftForChat } = createSendMessage({ inputText, attachments, inputLongBlobs })
    appendDraft('chat-1', [{ text: 'one', attachments: [{ id: 'f' }], longBlobs: { k: 'v' } }, { text: 'two', attachments: [], longBlobs: {} }])
    expect(inputText.value).toBe('typed\none\ntwo')
    expect(attachments.value).toEqual([{ id: 'f' }])
    expect(inputLongBlobs.value).toEqual({ k: 'v' })
    appendDraft('chat-2', [{ text: 'elsewhere', attachments: [], longBlobs: {} }])
    expect(inputText.value).toBe('typed\none\ntwo')
    _restoreDraftForChat('chat-2')
    expect(inputText.value).toBe('elsewhere')
  })

  // ─── 4. interrupt clears collaboration state and calls IPC ───────────────

  it('sets collaborationCancelled, clears runningAgentKeys, calls IPC stopAgent', async () => {
    const collaborationCancelled = ref(false)
    const isInCollaborationLoop = ref(true)
    const runningAgentKeys = reactive(new Set(['chat-1:agent1', 'chat-1:agent2', 'chat-2:agent1']))

    // Add a streaming assistant message so interrupt finds something to act on
    mockChat.messages = [
      { id: 'u1', role: 'user', content: 'Hello' },
      { id: 'msg1', role: 'assistant', content: 'Streaming...', streaming: true },
    ]

    const { interrupt } = createSendMessage({
      collaborationCancelled,
      isInCollaborationLoop,
      runningAgentKeys,
    })

    await interrupt('chat-1')

    // collaborationCancelled should be set to true
    expect(collaborationCancelled.value).toBe(true)

    // isInCollaborationLoop should be cleared
    expect(isInCollaborationLoop.value).toBe(false)

    // runningAgentKeys for chat-1 should be cleared, chat-2 preserved
    expect(runningAgentKeys.has('chat-1:agent1')).toBe(false)
    expect(runningAgentKeys.has('chat-1:agent2')).toBe(false)
    expect(runningAgentKeys.has('chat-2:agent1')).toBe(true)

    // IPC stopAgent should be called
    expect(mockElectronAPI.stopAgent).toHaveBeenCalledWith('chat-1')
  })

  // ─── 5. Draft save/restore ────────────────────────────────────────────────

  it('saves and restores draft text and attachments for a chat', () => {
    const inputText = ref('My draft text')
    const attachments = ref([{ id: 'a1', name: 'file.png' }])
    const { _saveDraftForChat, _restoreDraftForChat } = createSendMessage({ inputText, attachments })

    _saveDraftForChat('chat-1')

    // Clear input to simulate switching chats
    inputText.value = ''
    attachments.value = []

    _restoreDraftForChat('chat-1')

    expect(inputText.value).toBe('My draft text')
    expect(attachments.value).toHaveLength(1)
    expect(attachments.value[0].name).toBe('file.png')
  })

  it('deletes draft when input text and attachments are both empty', () => {
    const inputText = ref('Some text')
    const attachments = ref([])
    const { _saveDraftForChat, _restoreDraftForChat } = createSendMessage({ inputText, attachments })

    // Save a draft first
    _saveDraftForChat('chat-1')

    // Now clear and save empty
    inputText.value = ''
    _saveDraftForChat('chat-1')

    // Restore should give empty values
    inputText.value = 'leftover'
    _restoreDraftForChat('chat-1')
    expect(inputText.value).toBe('')
    expect(attachments.value).toHaveLength(0)
  })

  // ─── 6. Quote prepended ───────────────────────────────────────────────────

  it('prepends quoted message to text when quotedMessage is set', async () => {
    const inputText = ref('My reply')
    const quotedMessage = ref({
      content: 'Original quoted text',
      role: 'assistant',
    })
    const getQuotedSenderName = vi.fn(() => 'Agent One')
    const { sendMessage } = createSendMessage({ inputText, quotedMessage, getQuotedSenderName })

    await sendMessage()

    expect(mockElectronAPI.sendMessage).toHaveBeenCalledTimes(1)
    const callArg = mockElectronAPI.sendMessage.mock.calls[0][0]
    expect(callArg.text).toContain('> **Agent One:**')
    expect(callArg.text).toContain('Original quoted text')
    expect(callArg.text).toContain('My reply')
    // quotedMessage should be cleared after sending
    expect(quotedMessage.value).toBeNull()
  })

  // ─── 8. interrupt does nothing when no streaming/waiting msg ─────────────

  it('interrupt does nothing when no streaming/waiting assistant msg exists', async () => {
    mockChat.isRunning = false
    mockChat.messages = [{ id: 'u1', role: 'user', content: 'Hello' }]
    const inputText = ref('')
    const { interrupt } = createSendMessage({ inputText })

    await interrupt('chat-1')

    // Input should remain empty since there's no streaming/waiting msg
    expect(inputText.value).toBe('')
  })

  // ─── 9. rejectPlan ────────────────────────────────────────────────────────

  it('calls setPlanState with rejected', () => {
    const { rejectPlan } = createSendMessage()
    const msg = { id: 'plan-1' }

    rejectPlan(msg)

    expect(mockChatsStore.setPlanState).toHaveBeenCalledWith('chat-1', 'plan-1', 'rejected')
  })

  // ─── 10. refinePlan ───────────────────────────────────────────────────────

  it('rejects the plan and prefills inputText with refinement prompt', async () => {
    const inputText = ref('')
    const mentionInputRef = ref({ resetHeight: vi.fn(), focus: vi.fn() })
    const { refinePlan } = createSendMessage({ inputText, mentionInputRef })
    const msg = { id: 'plan-2' }

    refinePlan(msg)

    expect(mockChatsStore.setPlanState).toHaveBeenCalledWith('chat-1', 'plan-2', 'rejected')
    expect(inputText.value).toBe('Refine the plan: ')

    // After nextTick, focus should be called
    await nextTick()
    expect(mentionInputRef.value.focus).toHaveBeenCalled()
  })

  // ─── 11. sendMessage clears input after dispatch ──────────────────────────

  it('clears inputText, attachments, and draft after dispatching', async () => {
    const inputText = ref('Hello')
    const attachments = ref([{ id: 'a1', name: 'file.pdf' }])
    const { sendMessage } = createSendMessage({ inputText, attachments })

    await sendMessage()

    expect(inputText.value).toBe('')
    expect(attachments.value).toHaveLength(0)
  })

  // ─── 12. interrupt recall behaviour ───────────────────────────────────────

  it('interrupt with activity keeps bubbles and appends marker', async () => {
    mockChat.messages = [
      { id: 'u1', role: 'user', content: 'Hello' },
      { id: 'a1', role: 'assistant', content: 'Partial response', streaming: true },
    ]
    const inputText = ref('')
    const { interrupt } = createSendMessage({ inputText })

    await interrupt('chat-1')

    // User msg should remain, assistant msg should have marker
    expect(mockChat.messages.find(m => m.id === 'u1')).toBeTruthy()
    const assistantMsg = mockChat.messages.find(m => m.id === 'a1')
    expect(assistantMsg.content).toContain('[Request interrupted by user.]')
    expect(assistantMsg.streaming).toBe(false)
    expect(inputText.value).toBe('')
  })

  it('interrupt without activity recalls user msg and deletes both bubbles', async () => {
    mockChat.messages = [
      { id: 'u1', role: 'user', content: 'Hello' },
      { id: 'a1', role: 'assistant', content: '', streaming: true },
    ]
    const inputText = ref('')
    const { interrupt } = createSendMessage({ inputText })

    await interrupt('chat-1')

    // User msg should be recalled to textarea
    expect(inputText.value).toBe('Hello')
    // Both messages should be gone
    expect(mockChat.messages.find(m => m.id === 'u1')).toBeFalsy()
    expect(mockChat.messages.find(m => m.id === 'a1')).toBeFalsy()
  })

  // ─── 13. chat.mode flows through to loopConfig ───────────────────────────

  describe('standalone compaction', () => {
    it('requests native compaction for an external member', async () => {
      mockChat.messages = [{ role: 'user', content: 'Hello' }]
      mockConfigStore.config.providers = [{ id: 'cx', type: 'codex' }]
      mockAgentsStore.getAgentById.mockImplementationOnce(() => ({ id: 'agent1', name: 'Agent One', providerId: 'cx' }))
      try {
        await createSendMessage().compactContext()
        expect(mockElectronAPI.compactExternalMember).toHaveBeenCalledWith({ chatId: 'chat-1', agentId: 'agent1' })
        expect(mockElectronAPI.compactContextStandalone).not.toHaveBeenCalled()
        expect(mockChat.messages.at(-1)).toMatchObject({ role: 'system', content: 'chats.compactExternalDone' })
      } finally { delete mockConfigStore.config.providers }
    })
    it('reports failure and retains the original messages when the provider returns an empty summary', async () => {
      const prior = { role: 'user', content: 'Keep case number K-42' }
      mockChat.messages = [prior]
      mockElectronAPI.compactContextStandalone.mockResolvedValueOnce({ success: false, error: 'Compaction did not produce a valid summary' })
      const { compactContext } = createSendMessage()

      await compactContext()

      expect(mockChat.messages[0]).toEqual(prior)
      expect(mockChat.messages.some(message => message.compaction)).toBe(false)
      expect(mockChat.messages.at(-1)).toMatchObject({ role: 'system', content: 'chats.compactionFailed' })
    })

    it.each(['', '  ', '[Context compacted]'])('preserves history when the compact result is %j', async (assistantContent) => {
      const prior = { role: 'user', content: 'Keep case number K-42' }
      mockChat.messages = [prior]
      mockElectronAPI.compactContextStandalone.mockResolvedValueOnce({ success: true, assistantContent })
      const { compactContext } = createSendMessage()

      await compactContext()

      expect(mockChat.messages[0]).toEqual(prior)
      expect(mockChat.messages.some(message => message.compaction)).toBe(false)
      expect(mockChat.messages.at(-1)).toMatchObject({ role: 'system' })
    })

    it('does not checkpoint a summary if a new message arrived during the request', async () => {
      const prior = { role: 'user', content: 'Keep case number K-42' }
      const newer = { role: 'user', content: 'Also keep case number K-43' }
      mockChat.messages = [prior]
      mockElectronAPI.compactContextStandalone.mockImplementationOnce(async () => {
        mockChat.messages.push(newer)
        return { success: true, assistantContent: 'Case number K-42 was discussed.' }
      })
      const { compactContext } = createSendMessage()

      await compactContext()

      expect(mockChat.messages.slice(0, 2)).toEqual([prior, newer])
      expect(mockChat.messages.some(message => message.compaction)).toBe(false)
    })

    it('creates a checkpoint when the provider returns a usable summary of the current history', async () => {
      mockChat.messages = [{ role: 'user', content: 'Keep case number K-42' }]
      mockElectronAPI.compactContextStandalone.mockResolvedValueOnce({ success: true, assistantContent: '  Case number K-42 was discussed.  ' })
      const { compactContext } = createSendMessage()

      await compactContext()

      expect(mockChat.messages.find(message => message.role === 'assistant')).toMatchObject({
        content: 'Case number K-42 was discussed.',
        compaction: true,
        hidden: true,
        _compactionAgentId: 'agent1',
      })
    })
  })

  describe('chat.mode flows through to loopConfig', () => {
    it('productivity mode chat passes mode="productivity" and chatWorkingPath', async () => {
      mockChat.mode = 'productivity'
      mockChat.workingPath = '/work'
      const inputText = ref('Hello')
      const { sendMessage } = createSendMessage({ inputText })

      await sendMessage()

      expect(mockElectronAPI.sendMessage).toHaveBeenCalledTimes(1)
      const meta = mockElectronAPI.sendMessage.mock.calls[0][0].targetChatMeta
      expect(meta.mode).toBe('productivity')
      expect(meta.chatWorkingPath).toBe('/work')
      expect(meta).not.toHaveProperty('codingMode')
      expect(meta).not.toHaveProperty('codingProvider')
    })

    it('chat mode passes mode="chat" and chatWorkingPath=null (ignores workingPath)', async () => {
      mockChat.mode = 'chat'
      mockChat.workingPath = '/should-be-ignored'
      const inputText = ref('Hello')
      const { sendMessage } = createSendMessage({ inputText })

      await sendMessage()

      expect(mockElectronAPI.sendMessage).toHaveBeenCalledTimes(1)
      const meta = mockElectronAPI.sendMessage.mock.calls[0][0].targetChatMeta
      expect(meta.mode).toBe('chat')
      expect(meta.chatWorkingPath).toBeNull()
      expect(meta).not.toHaveProperty('codingMode')
    })

    it('productivity mode without workingPath yields chatWorkingPath=null', async () => {
      mockChat.mode = 'productivity'
      mockChat.workingPath = null
      const inputText = ref('Hello')
      const { sendMessage } = createSendMessage({ inputText })

      await sendMessage()

      expect(mockElectronAPI.sendMessage).toHaveBeenCalledTimes(1)
      const meta = mockElectronAPI.sendMessage.mock.calls[0][0].targetChatMeta
      expect(meta.mode).toBe('productivity')
      expect(meta.chatWorkingPath).toBeNull()
    })

    it('productivity chat with useAiDoc unset sends aiDocEnabled=true', async () => {
      mockChat.mode = 'productivity'
      mockChat.workingPath = '/work'
      delete mockChat.useAiDoc
      const inputText = ref('Hello')
      const { sendMessage } = createSendMessage({ inputText })

      await sendMessage()

      const meta = mockElectronAPI.sendMessage.mock.calls[0][0].targetChatMeta
      expect(meta.aiDocEnabled).toBe(true)
    })

    it('productivity chat with useAiDoc=false sends aiDocEnabled=false', async () => {
      mockChat.mode = 'productivity'
      mockChat.workingPath = '/work'
      mockChat.useAiDoc = false
      const inputText = ref('Hello')
      const { sendMessage } = createSendMessage({ inputText })

      await sendMessage()

      const meta = mockElectronAPI.sendMessage.mock.calls[0][0].targetChatMeta
      expect(meta.aiDocEnabled).toBe(false)
    })

    it('chat mode sends aiDocEnabled=false', async () => {
      mockChat.mode = 'chat'
      mockChat.useAiDoc = true
      const inputText = ref('Hello')
      const { sendMessage } = createSendMessage({ inputText })

      await sendMessage()

      const meta = mockElectronAPI.sendMessage.mock.calls[0][0].targetChatMeta
      expect(meta.aiDocEnabled).toBe(false)
    })
  })
})


// ── buildToolLog (tool history injection) ────────────────────────────────────

import { buildToolLog } from '../useSendMessage'

describe('buildToolLog', () => {
  it('keeps the start and the end of a long output and says how much is left out', () => {
    const log = buildToolLog([{ name: 'x', input: {}, output: 'HEAD' + 'a'.repeat(3000) + 'TAIL' }])
    expect(log).toContain('HEAD')
    expect(log).toContain('TAIL')
    expect(log).toContain('[truncated: 2208 chars omitted]')
    expect(log.length).toBeLessThan(1000)
  })

  it('returns empty string for empty/null segments', () => {
    expect(buildToolLog(null)).toBe('')
    expect(buildToolLog([])).toBe('')
    expect(buildToolLog(undefined)).toBe('')
  })

  it('marks successful tool calls with ✓', () => {
    const segs = [{ name: 'execute_shell', input: { command: 'ls' }, output: 'file.txt\ndir/' }]
    const log = buildToolLog(segs)
    expect(log).toContain('1. ✓ execute_shell')
    expect(log).toContain('file.txt')
  })

  it('marks failed tool calls with ✗ for common error patterns', () => {
    const errorOutputs = [
      'Error: spawn cd ENOENT',
      'Traceback (most recent call last):',
      'ModuleNotFoundError: No module named foo',
      'fatal: not a git repository',
      '/bin/bash: python: command not found',
      'No such file or directory',
      'FIND: Invalid switch',
      'ImportError: cannot import name xyz',
    ]
    for (const output of errorOutputs) {
      const segs = [{ name: 'shell', input: {}, output }]
      const log = buildToolLog(segs)
      expect(log).toContain('1. ✗ shell'), `Should mark as error: ${output}`
    }
  })

  it('marks non-zero exit codes as errors', () => {
    // Real tool output format: JSON with exit_code field
    const segs = [{ name: 'shell', input: {}, output: '{\n  "text": "FIND: Invalid switch",\n  "exit_code": 2\n}' }]
    const log = buildToolLog(segs)
    expect(log).toContain('✗')
  })

  it('includes full input up to 500 chars (not truncated at 120)', () => {
    const longCmd = 'cd /d Z:\\home\\young\\.claude && python -m skills.jira.scripts.jira_cli search --jql project=RNDDS ORDER BY created DESC --max-results 5 --fields summary,status,assignee,priority'
    const segs = [{
      name: 'execute_shell',
      input: { command: 'cmd', args: ['/c', longCmd] },
      output: 'Found 5 issues',
    }]
    const log = buildToolLog(segs)
    // The full command should be visible (it's ~190 chars as JSON, well under 500)
    expect(log).toContain('project=RNDDS')
    expect(log).toContain('ORDER BY created DESC')
    expect(log).toContain('--max-results 5')
  })

  it('shows both failed and successful commands so LLM can see the difference', () => {
    const segs = [
      {
        name: 'execute_shell',
        input: { command: 'cmd', args: ['/c', 'python -m jira search --jql "project = RNDDS"'] },
        output: 'Error: Validation error: The quoted string has not been completed',
      },
      {
        name: 'execute_shell',
        input: { command: 'cmd', args: ['/c', 'python -m jira search --jql project=RNDDS'] },
        output: 'Found 5 issue(s)',
      },
    ]
    const log = buildToolLog(segs)
    // Failed: with quotes (JSON-escaped as \")
    expect(log).toContain('1. ✗')
    expect(log).toContain('\\"project = RNDDS\\"')
    // Succeeded: without quotes
    expect(log).toContain('2. ✓')
    expect(log).toContain('project=RNDDS')
  })

  it('wraps output in [Tool execution log...] block', () => {
    const segs = [{ name: 'test_tool', input: {}, output: 'ok' }]
    const log = buildToolLog(segs)
    expect(log).toMatch(/^\n\n\[Tool execution log from this response:\n/)
    expect(log).toMatch(/\n\]$/)
  })

  it('handles multiple tool calls in sequence', () => {
    const segs = [
      { name: 'load_skill', input: { skill_id: 'jira' }, output: '{"success":true}' },
      { name: 'execute_shell', input: { command: 'cd' }, output: 'Error: ENOENT' },
      { name: 'execute_shell', input: { command: 'bash' }, output: 'success' },
    ]
    const log = buildToolLog(segs)
    expect(log).toContain('1. ✓ load_skill')
    expect(log).toContain('2. ✗ execute_shell')
    expect(log).toContain('3. ✓ execute_shell')
  })

  it('handles string input format', () => {
    const segs = [{ name: 'tool', input: 'raw string input that is quite long', output: 'ok' }]
    const log = buildToolLog(segs)
    expect(log).toContain('raw string input')
  })

  it('handles missing/undefined output gracefully', () => {
    const segs = [{ name: 'tool', input: {}, output: undefined }]
    const log = buildToolLog(segs)
    expect(log).toContain('1. ✗ tool') // no output = error
  })
})
