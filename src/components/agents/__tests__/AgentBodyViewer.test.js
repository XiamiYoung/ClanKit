// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { shallowMount } from '@vue/test-utils'
import { ref } from 'vue'
import { createPinia, setActivePinia } from 'pinia'

// ── Mock stores ─────────────────────────────────────────────────────────────

vi.mock('../../../stores/agents', () => ({
  useAgentsStore: () => ({
    agents: [],
    getAgentById: vi.fn(id => undefined),
    loadAgents: vi.fn(),
  }),
  BUILTIN_SYSTEM_AGENT_ID: '__builtin_system__',
}))

vi.mock('../../../stores/models', () => ({
  useModelsStore: () => ({
    models: [],
    loadModels: vi.fn(),
    getModelLabel: vi.fn(() => ''),
    getModelsForProvider: vi.fn(id => id === 'gpt' ? [{ id: 'sol', name: 'Sol', efforts: ['low', 'high'] }] : id === 'cx2' ? [{ id: 'small', name: 'Small', efforts: ['low'], defaultEffort: 'low' }, { id: 'large', name: 'Large', efforts: ['low', 'high'], defaultEffort: 'high', toolDefault: true }] : id === 'cx' ? [{ id: 'small', name: 'Small', efforts: ['low', 'medium'] }, { id: 'large', name: 'Large', efforts: ['low', 'medium', 'max'] }] : []),
    fetchModelsForProvider: vi.fn().mockResolvedValue(true),
    isLoading: vi.fn(() => false),
  }),
}))

vi.mock('../../../stores/config', () => ({
  useConfigStore: () => ({
    config: { providers: [{ id: 'cx', type: 'codex' }, { id: 'cx2', type: 'codex' }, { id: 'gpt', type: 'openai_chatgpt' }, { id: 'cc', type: 'claude_code' }, { id: 'p1', type: 'anthropic' }], language: 'en' },
    language: 'en',
    activeProviders: ['cx', 'p1', 'gpt'],
    getProviderDisplayName: vi.fn(() => ''),
  }),
}))

vi.mock('../../../stores/tools', () => ({
  useToolsStore: () => ({
    tools: [],
    loadTools: vi.fn(),
  }),
}))

vi.mock('../../../stores/skills', () => ({
  useSkillsStore: () => ({
    skills: [],
    loadSkills: vi.fn(),
  }),
}))

vi.mock('../../../stores/mcp', () => ({
  useMcpStore: () => ({
    servers: [],
    loadServers: vi.fn(),
  }),
}))

vi.mock('../../../stores/knowledge', () => ({
  useKnowledgeStore: () => ({
    bases: [],
    loadBases: vi.fn(),
  }),
}))

vi.mock('../../../i18n/useI18n', () => ({
  useI18n: () => ({ t: (key) => key, locale: ref('en') }),
}))

vi.mock('../agentAvatars', () => ({
  getAvatarDataUri: vi.fn(() => ''),
  FEATURED_AVATARS: [{ id: 'featured:openai', kind: 'brand' }],
  STYLES: [{ key: 'avataaars', label: 'Avataaars' }],
  generateRandomBatch: vi.fn(() => []),
}))

vi.mock('../../../utils/agentDefinitionPrompts', () => ({
  buildAgentEnhancementPrompt: vi.fn(),
  buildAgentGenerationPrompt: vi.fn(),
  detectAgentLanguage: vi.fn(() => 'en'),
  extractJsonPayload: vi.fn(),
}))

vi.mock('../../../utils/edgeVoices', () => ({
  EDGE_VOICES: [{ id: 'en-US-default', name: 'Default', locale: 'en-US' }],
  OPENAI_VOICES: [{ id: 'alloy', name: 'Alloy' }],
  getDefaultVoiceForLocale: vi.fn(() => 'en-US-default'),
}))

vi.stubGlobal('window', {
  ...globalThis.window,
  electronAPI: {
    sendUtilityMessage: vi.fn().mockResolvedValue({ text: '{}' }),
    memory: {
      // blob contract
      read:    vi.fn().mockResolvedValue(''),
      write:   vi.fn().mockResolvedValue(true),
      // structured CRUD
      listEntries:  vi.fn().mockResolvedValue({ rows: [], meta: null }),
      addEntry:     vi.fn().mockResolvedValue({ success: true, row: { id: 'new-row', section: 'Preferences', content: 'x' } }),
      updateEntry:  vi.fn().mockResolvedValue({ success: true }),
      deleteEntry:  vi.fn().mockResolvedValue({ success: true }),
      search:       vi.fn().mockResolvedValue({ rows: [] }),
      reindex:      vi.fn().mockResolvedValue({ success: true, count: 0 }),
    },
  },
  IntersectionObserver: class { observe() {} unobserve() {} disconnect() {} },
  ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
})

import AgentBodyViewer from '../AgentBodyViewer.vue'

// ── Helpers ─────────────────────────────────────────────────────────────────

function mountViewer(propsOverrides = {}) {
  return shallowMount(AgentBodyViewer, {
    props: {
      agentId: 'agent-1',
      agentType: 'system',
      agentName: 'Test Agent',
      agentDescription: 'A helpful assistant',
      agentPrompt: 'You are a test agent.',
      ...propsOverrides,
    },
    global: {
      stubs: {
        Teleport: { template: '<div><slot /></div>' },
        AppButton: { template: '<button><slot /></button>' },
        ComboBox: { template: '<div />' },
        AvatarPicker: { template: '<div />' },
      },
    },
  })
}

// ── Tests ────────────────────────────────────────────────────────────────────

beforeEach(() => {
  setActivePinia(createPinia())
})

describe('AgentBodyViewer', () => {

  it('renders agent name in the header', () => {
    const wrapper = mountViewer()
    const title = wrapper.find('.bv-title')
    expect(title.exists()).toBe(true)
    expect(title.text()).toContain('Test Agent')
  })

  it('renders description field with provided text', () => {
    const wrapper = mountViewer({ agentDescription: 'My description' })
    const textarea = wrapper.find('.bv-textarea')
    expect(textarea.exists()).toBe(true)
  })

  it('shows readonly text instead of inputs when readOnly is true', () => {
    const wrapper = mountViewer({ readOnly: true })
    expect(wrapper.findAll('.bv-readonly-text').length).toBeGreaterThan(0)
    expect(wrapper.find('.bv-input').exists()).toBe(false)
  })

  it('edits chat overrides without changing global memory', async () => {
    window.electronAPI.memory.write.mockClear()
    window.electronAPI.memory.read.mockResolvedValueOnce('Default memory')
    const wrapper = mountViewer({
      fromChat: true, readOnly: true, agentProviderId: 'p1', agentModelId: 'm1',
      agentRequiredSkillIds: ['default'], chatOverrides: { requiredSkillIds: [], memoryOverride: 'Private memory' },
    })
    await vi.waitFor(() => expect(wrapper.vm.memoryLoaded).toBe(true))
    expect(wrapper.findAll('.bv-chat-badge').length).toBe(2)
    wrapper.vm.togglePanel('memory')
    await wrapper.vm.$nextTick()
    expect(wrapper.find('.bv-detail-body textarea').exists()).toBe(true)
    wrapper.vm.chatMemoryDraft = 'Chat memory'
    await wrapper.vm.$nextTick()
    wrapper.vm.saveAll()
    expect(wrapper.emitted('update-agent')[0][0]).toMatchObject({
      providerId: 'p1', modelId: 'm1', requiredSkillIds: [], memoryOverride: 'Chat memory',
    })
    expect(window.electronAPI.memory.write).not.toHaveBeenCalled()
  })

  it('edits the switches of an external member for one chat, keeping its provider fixed', async () => {
    const wrapper = mountViewer({
      fromChat: true, readOnly: true, agentProviderId: 'cx', agentModelId: 'large',
      agentExternalOptions: { sendKnowledge: false },
      chatOverrides: { modelId: null, externalOptions: { sendKnowledge: true, useNativeMcp: false } },
    })
    // Model, knowledge and MCP differ from the member's own settings.
    expect(wrapper.findAll('.bv-chat-badge').length).toBe(3)
    wrapper.vm.togglePanel('mcp')
    await wrapper.vm.$nextTick()
    expect(wrapper.find('[data-test="use-native-mcp"]').element.checked).toBe(false)
    expect(wrapper.find('[data-test="use-native-mcp"]').element.disabled).toBe(false)
    wrapper.vm.saveAll()
    const saved = wrapper.emitted('update-agent')[0][0]
    expect(saved).not.toHaveProperty('providerId')
    expect(saved.modelId).toBeNull()
    expect(saved.voiceId).toBeUndefined()
    expect(saved.externalOptions).toMatchObject({ sendKnowledge: true, useNativeMcp: false, sendMemory: true })
  })

  it('returns the switches of a panel to the member defaults', async () => {
    const wrapper = mountViewer({
      fromChat: true, readOnly: true, agentProviderId: 'cx',
      chatOverrides: { externalOptions: { useNativeMcp: false } },
    })
    wrapper.vm.togglePanel('mcp')
    await wrapper.vm.$nextTick()
    wrapper.find('.bv-reset-chat').element.click()
    await wrapper.vm.$nextTick()
    expect(wrapper.find('[data-test="use-native-mcp"]').element.checked).toBe(true)
    expect(wrapper.find('.bv-reset-chat').exists()).toBe(false)
  })

  it('does not offer external tools as the chat provider of a built-in agent', async () => {
    const wrapper = mountViewer({ fromChat: true, readOnly: true, agentProviderId: 'p1', agentModelId: 'm1' })
    expect(wrapper.vm.activeProviderOptions.map(option => option.id)).toEqual(['p1', 'gpt'])
  })

  it('offers the thinking levels of the selected external model and saves the choice', async () => {
    const wrapper = mountViewer({ agentProviderId: 'cx', agentModelId: 'large', agentAvatar: 'a1', agentVoiceId: 'v', agentExternalOptions: { effort: 'max' } })
    const ids = () => wrapper.vm.effortOptions.map(option => option.id)
    expect(ids()).toEqual(['default', 'low', 'medium', 'max'])
    wrapper.vm.togglePanel('model')
    await wrapper.vm.$nextTick()
    expect(wrapper.find('[data-test="thinking-effort"]').exists()).toBe(true)
    // The level goes away with a model that does not offer it.
    wrapper.vm.selectModel('small')
    expect(wrapper.vm.draftEffort).toBeNull()
    // The tool's default model: only what every model offers.
    wrapper.vm.selectModel(null)
    expect(ids()).toEqual(['default', 'low', 'medium'])
    wrapper.vm.selectEffort('medium')
    wrapper.vm.saveAll()
    expect(wrapper.emitted('update-agent')[0][0].externalOptions.effort).toBe('medium')
  })

  it('changes the thinking effort with one click from any state', async () => {
    const wrapper = mountViewer({ agentProviderId: 'cx', agentModelId: 'large' })
    wrapper.vm.togglePanel('model')
    await wrapper.vm.$nextTick()
    const level = id => wrapper.find(`[data-test="effort-${id}"]`)
    const pressed = () => wrapper.findAll('[data-test="thinking-effort"] button[aria-pressed="true"]').map(button => button.text())
    expect(pressed()).toEqual(['external.toolDefault'])
    for (const [id, shown] of [['medium', 'Medium'], ['max', 'Max'], ['default', 'external.toolDefault']]) {
      level(id).element.click()
      await wrapper.vm.$nextTick()
      expect(pressed()).toEqual([shown])
    }
  })

  it('names what the tool default currently stands for', async () => {
    const wrapper = mountViewer({ agentProviderId: 'cx2', agentModelId: null })
    wrapper.vm.togglePanel('model')
    await wrapper.vm.$nextTick()
    const text = id => wrapper.find(`[data-test="${id}"]`).text()
    expect(text('tool-default')).toBe('external.toolDefault (Large)')
    expect(text('effort-default')).toBe('external.toolDefault (High)')
    wrapper.vm.selectModel('small')
    await wrapper.vm.$nextTick()
    expect(text('effort-default')).toBe('external.toolDefault (Low)')
    expect(text('tool-default')).toBe('external.toolDefault (Large)')
  })

  it('offers the thinking levels of a ChatGPT subscription model and saves the choice', async () => {
    const wrapper = mountViewer({ agentProviderId: 'gpt', agentModelId: 'sol', agentPrompt: 'p', agentDescription: 'd', agentVoiceId: 'v', agentAvatar: 'a' })
    wrapper.vm.togglePanel('model')
    await wrapper.vm.$nextTick()
    expect(wrapper.findAll('[data-test="thinking-effort"] button').map(button => button.text())).toEqual(['external.modelDefault', 'Low', 'High'])
    // No tool entry: a subscription member always names its model.
    expect(wrapper.find('[data-test="tool-default"]').exists()).toBe(false)
    wrapper.find('[data-test="effort-high"]').element.click()
    await wrapper.vm.$nextTick()
    wrapper.vm.saveAll()
    expect(wrapper.emitted('update-agent')?.at(-1)[0].externalOptions.effort).toBe('high')
  })

  it('overrides the thinking effort of a ChatGPT subscription member for one chat', async () => {
    const wrapper = mountViewer({ fromChat: true, readOnly: true, agentProviderId: 'gpt', agentModelId: 'sol' })
    wrapper.vm.selectEffort('low')
    wrapper.vm.saveAll()
    expect(wrapper.emitted('update-agent').at(-1)[0].effort).toBe('low')
  })

  it('overrides the thinking effort for one chat', async () => {
    const wrapper = mountViewer({
      fromChat: true, readOnly: true, agentProviderId: 'cx', agentModelId: 'large',
      agentExternalOptions: { effort: 'low' }, chatOverrides: { effort: 'max' },
    })
    expect(wrapper.vm.draftEffort).toBe('max')
    expect(wrapper.findAll('.bv-chat-badge').length).toBe(1)
    wrapper.vm.selectEffort('default')
    wrapper.vm.saveAll()
    expect(wrapper.emitted('update-agent')[0][0].effort).toBeNull()
    wrapper.vm.resetChatPanel('model')
    expect(wrapper.vm.draftEffort).toBe('low')
  })

  it('shows no thinking effort for a built-in agent', async () => {
    const wrapper = mountViewer({ agentProviderId: 'p1', agentModelId: 'm1' })
    wrapper.vm.togglePanel('model')
    await wrapper.vm.$nextTick()
    expect(wrapper.find('[data-test="thinking-effort"]').exists()).toBe(false)
  })

  it('shows capability hotspots for system agent type', () => {
    const wrapper = mountViewer({ agentType: 'system' })
    // System agents should have tool/skill/knowledge/mcp hotspots
    const hotspots = wrapper.findAll('.bv-hotspot')
    expect(hotspots.length).toBeGreaterThanOrEqual(4)
  })

  it('lets external members set every capability', async () => {
    const wrapper = mountViewer({ agentProviderId: 'cx' })
    expect(wrapper.find('.bv-textarea-grow').attributes('disabled')).toBeUndefined()
    expect(wrapper.find('.bv-external-note').exists()).toBe(true)
    for (const panel of ['model', 'voice', 'knowledge', 'mcp', 'skills', 'tools', 'memory']) {
      wrapper.vm.togglePanel(panel)
      await wrapper.vm.$nextTick()
      expect(wrapper.find('[inert]').exists(), panel).toBe(false)
      wrapper.vm.togglePanel(panel)
    }
  })

  it('defaults a new external member to explicit opt-in for ClanKit capabilities', async () => {
    const wrapper = mountViewer({ isNew: true, agentProviderId: 'cx', agentAvatar: 'a1', agentVoiceId: 'v' })
    wrapper.vm.togglePanel('tools')
    await wrapper.vm.$nextTick()
    expect(wrapper.find('[data-test="send-clankit-tools"]').element.checked).toBe(false)
    wrapper.vm.saveAll()
    expect(wrapper.emitted('update-agent')[0][0].externalOptions).toMatchObject({ sendAgentDefinition: false, sendKnowledge: false, sendMemory: true, sendClanKitSkills: false, sendClanKitMcp: false, sendClanKitTools: false })
  })

  it.each(['cc', 'cx'])('lets %s members switch native MCP servers and skills separately', async providerId => {
    const wrapper = mountViewer({ agentProviderId: providerId, agentAvatar: 'a1', agentVoiceId: 'v', agentExternalOptions: { useNativeMcp: false } })
    wrapper.vm.togglePanel('mcp')
    await wrapper.vm.$nextTick()
    expect(wrapper.find('[data-test="use-native-mcp"]').element.checked).toBe(false)
    wrapper.vm.togglePanel('mcp')
    wrapper.vm.togglePanel('skills')
    await wrapper.vm.$nextTick()
    const toggle = wrapper.find('[data-test="use-native-skills"]')
    expect(toggle.element.checked).toBe(true)
    toggle.element.checked = false
    toggle.element.dispatchEvent(new toggle.element.ownerDocument.defaultView.Event('change', { bubbles: true }))
    await wrapper.vm.$nextTick()
    wrapper.vm.saveAll()
    expect(wrapper.emitted('update-agent')[0][0].externalOptions).toMatchObject({ useNativeMcp: false, useNativeSkills: false })
  })

  it('saves the memory switch of an external member', async () => {
    const wrapper = mountViewer({ agentProviderId: 'cx', agentAvatar: 'a1', agentVoiceId: 'v', agentExternalOptions: { sendMemory: false } })
    wrapper.vm.togglePanel('memory')
    await wrapper.vm.$nextTick()
    const toggle = wrapper.find('[data-test="send-memory"]')
    expect(toggle.element.checked).toBe(false)
    toggle.element.checked = true
    toggle.element.dispatchEvent(new toggle.element.ownerDocument.defaultView.Event('change', { bubbles: true }))
    await wrapper.vm.$nextTick()
    wrapper.vm.saveAll()
    expect(wrapper.emitted('update-agent')[0][0].externalOptions.sendMemory).toBe(true)
  })

  it('keeps the definition and capabilities when switching to an external provider', async () => {
    const wrapper = mountViewer({
      agentAvatar: 'a1', agentVoiceId: 'v', agentProviderId: 'p1', agentModelId: 'm1',
      agentRequiredSkillIds: ['s1'], agentRequiredToolIds: ['t1'],
    })
    wrapper.vm.selectProvider('cx')
    await wrapper.vm.$nextTick()
    expect(wrapper.find('.bv-textarea-grow').attributes('disabled')).toBeUndefined()
    wrapper.vm.saveAll()
    expect(wrapper.emitted('update-agent')[0][0]).toMatchObject({
      providerId: 'cx', modelId: null, prompt: 'You are a test agent.',
      requiredSkillIds: ['s1'], requiredToolIds: ['t1'],
    })
  })

  it('saves and displays the external definition switch', async () => {
    const wrapper = mountViewer({ agentProviderId: 'cx', agentAvatar: 'a1', agentVoiceId: 'v', agentExternalOptions: { sendAgentDefinition: false } })
    const toggle = wrapper.find('[data-test="send-agent-definition"]')
    expect(toggle.element.checked).toBe(false)
    toggle.element.checked = true
    toggle.element.dispatchEvent(new toggle.element.ownerDocument.defaultView.Event('change', { bubbles: true }))
    await wrapper.vm.$nextTick()
    expect(toggle.element.checked).toBe(true)
    wrapper.vm.saveAll()
    expect(wrapper.emitted('update-agent')[0][0].externalOptions.sendAgentDefinition).toBe(true)
    const readonly = mountViewer({ agentProviderId: 'cx', readOnly: true, agentExternalOptions: { sendAgentDefinition: false } })
    expect(readonly.find('[data-test="send-agent-definition"]').element.checked).toBe(false)
    expect(readonly.find('[data-test="send-agent-definition"]').element.disabled).toBe(true)
  })

  it('saves and displays the external knowledge switch', async () => {
    const wrapper = mountViewer({ agentProviderId: 'cx', agentAvatar: 'a1', agentVoiceId: 'v', agentExternalOptions: { sendKnowledge: false } })
    wrapper.vm.togglePanel('knowledge')
    await wrapper.vm.$nextTick()
    const toggle = wrapper.find('[data-test="send-knowledge"]')
    expect(toggle.element.checked).toBe(false)
    toggle.element.checked = true
    toggle.element.dispatchEvent(new toggle.element.ownerDocument.defaultView.Event('change', { bubbles: true }))
    await wrapper.vm.$nextTick()
    wrapper.vm.saveAll()
    expect(wrapper.emitted('update-agent')[0][0].externalOptions.sendKnowledge).toBe(true)
  })

  it('keeps each skill source and its list under its own switch', async () => {
    const wrapper = mountViewer({ agentProviderId: 'cx', agentAvatar: 'a1', agentVoiceId: 'v' })
    wrapper.vm.togglePanel('skills')
    await wrapper.vm.$nextTick()
    const clankit = wrapper.find('[data-test="clankit-skills"]')
    const native = wrapper.find('[data-test="native-skills"]')
    expect(clankit.find('[data-test="send-clankit-skills"]').exists()).toBe(true)
    expect(clankit.find('[data-test="use-native-skills"]').exists()).toBe(false)
    expect(native.find('[data-test="use-native-skills"]').exists()).toBe(true)
    expect(native.find('native-source-list-stub').exists()).toBe(true)
    expect(clankit.find('native-source-list-stub').exists()).toBe(false)
    const toggle = clankit.find('[data-test="send-clankit-skills"]').element
    toggle.checked = false
    toggle.dispatchEvent(new toggle.ownerDocument.defaultView.Event('change', { bubbles: true }))
    await wrapper.vm.$nextTick()
    // Nothing can be picked from a source that is switched off.
    expect(wrapper.find('[data-test="clankit-skills"] .bv-cap-list').exists()).toBe(false)
    expect(wrapper.find('[data-test="clankit-skills"]').text()).toContain('external.skillsDisabled')
  })

  it.each(['cc', 'cx'])('lets %s members enable assigned ClanKit skills', async providerId => {
    const wrapper = mountViewer({ agentProviderId: providerId, agentAvatar: 'a1', agentVoiceId: 'v', agentExternalOptions: { sendClanKitSkills: false } })
    wrapper.vm.togglePanel('skills')
    await wrapper.vm.$nextTick()
    const toggle = wrapper.find('[data-test="send-clankit-skills"]')
    expect(toggle.element.checked).toBe(false)
    toggle.element.checked = true
    toggle.element.dispatchEvent(new toggle.element.ownerDocument.defaultView.Event('change', { bubbles: true }))
    await wrapper.vm.$nextTick()
    wrapper.vm.saveAll()
    expect(wrapper.emitted('update-agent')[0][0].externalOptions.sendClanKitSkills).toBe(true)
  })

  it('saves the independent ClanKit MCP switch for external members', async () => {
    const wrapper = mountViewer({ agentProviderId: 'cx', agentAvatar: 'a1', agentVoiceId: 'v', agentExternalOptions: { sendClanKitMcp: false } })
    wrapper.vm.togglePanel('mcp')
    await wrapper.vm.$nextTick()
    const toggle = wrapper.find('[data-test="send-clankit-mcp"]')
    expect(toggle.element.checked).toBe(false)
    toggle.element.checked = true
    toggle.element.dispatchEvent(new toggle.element.ownerDocument.defaultView.Event('change', { bubbles: true }))
    await wrapper.vm.$nextTick()
    wrapper.vm.saveAll()
    expect(wrapper.emitted('update-agent')[0][0].externalOptions.sendClanKitMcp).toBe(true)
  })

  it('allows Claude Code native MCP to be changed independently', async () => {
    const wrapper = mountViewer({ agentProviderId: 'cc', agentAvatar: 'a1', agentVoiceId: 'v', agentExternalOptions: { useNativeMcp: false } })
    wrapper.vm.togglePanel('mcp')
    await wrapper.vm.$nextTick()
    const toggle = wrapper.find('[data-test="use-native-mcp"]')
    expect(toggle.element.checked).toBe(false)
    toggle.element.checked = true
    toggle.element.dispatchEvent(new toggle.element.ownerDocument.defaultView.Event('change', { bubbles: true }))
    await wrapper.vm.$nextTick()
    wrapper.vm.saveAll()
    expect(wrapper.emitted('update-agent')[0][0].externalOptions.useNativeMcp).toBe(true)
  })

  it('selects an external model or the tool default', async () => {
    const wrapper = mountViewer({ agentProviderId: 'cx', agentAvatar: 'a1', agentVoiceId: 'v' })
    wrapper.vm.togglePanel('model')
    await wrapper.vm.$nextTick()
    expect(wrapper.find('[data-test="tool-default"]').exists()).toBe(true)
    expect(wrapper.findAll('.bv-model-item').map(item => item.text())).toEqual(['external.toolDefault', 'Small', 'Large'])
    wrapper.vm.draftModelId = 'large'
    wrapper.vm.saveAll()
    expect(wrapper.emitted('update-agent')[0][0]).toMatchObject({ providerId: 'cx', modelId: 'large' })
  })

  it('does not start a new agent on an external tool when another provider exists', () => {
    const wrapper = mountViewer({ isNew: true })
    expect(wrapper.find('.bv-external-note').exists()).toBe(false)
  })

  it('saves an external agent without a definition or model', () => {
    const wrapper = mountViewer({ agentProviderId: 'cx', agentPrompt: '', agentAvatar: 'a1', agentVoiceId: 'v' })
    wrapper.vm.saveAll()
    expect(wrapper.emitted('update-agent')[0][0]).toMatchObject({ providerId: 'cx', modelId: null })
  })

  it('calls memory:list-entries via electronAPI when mounting an existing agent', async () => {
    window.electronAPI.memory.listEntries.mockClear()
    mountViewer({ agentType: 'system' })
    await Promise.resolve()
    await Promise.resolve()
    expect(window.electronAPI.memory.listEntries).toHaveBeenCalledWith('agent-1', 'system')
  })

  it('does not call memory:list-entries when isNew=true (creation flow)', () => {
    window.electronAPI.memory.listEntries.mockClear()
    mountViewer({ isNew: true })
    expect(window.electronAPI.memory.listEntries).not.toHaveBeenCalled()
  })
})
