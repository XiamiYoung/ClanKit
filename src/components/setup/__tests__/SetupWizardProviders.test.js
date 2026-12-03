// @vitest-environment happy-dom
import { describe, it, expect, vi } from 'vitest'
import { shallowMount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { nextTick } from 'vue'
vi.mock('vue-router', () => ({ useRouter: () => ({ push: vi.fn() }) }))
import SetupWizard from '../SetupWizard.vue'
import { useModelsStore } from '../../../stores/models'
import { useAgentsStore } from '../../../stores/agents'

describe('first-run provider setup', () => {
  it('explains both provider categories and preserves each selection while switching', async () => {
    setActivePinia(createPinia())
    const wrapper = shallowMount(SetupWizard, { props: { visible: false }, global: { stubs: { teleport: true } } })
    await wrapper.setProps({ visible: true })
    wrapper.vm.step = 3
    await nextTick()
    expect(wrapper.find('.sw-provider-tabs [aria-selected="true"]').text()).toContain('Subscription')
    expect(wrapper.vm.selectedProviderType).toBe('claude_code')
    wrapper.vm.selectProviderCategory('api')
    await nextTick()
    expect(wrapper.find('.sw-provider-category-hint').text()).toContain('API')
    wrapper.vm.selectWizardProvider('anthropic')
    wrapper.vm.selectProviderCategory('subscription')
    await nextTick()
    expect(wrapper.find('.sw-provider-category-hint').text()).toContain('subscription')
    wrapper.vm.selectWizardProvider('codex')
    wrapper.vm.selectProviderCategory('api')
    expect(wrapper.vm.selectedProviderType).toBe('anthropic')
    wrapper.vm.selectProviderCategory('subscription')
    expect(wrapper.vm.selectedProviderType).toBe('codex')
  })
  it('offers local agents and subscription providers and checks the selected tool', async () => {
    setActivePinia(createPinia())
    const wrapper = shallowMount(SetupWizard, { props: { visible: false }, global: { stubs: { teleport: true } } })
    wrapper.vm.step = 3
    await wrapper.setProps({ visible: true })
    wrapper.vm.step = 3
    await nextTick()
    expect(wrapper.text()).not.toContain('Mistral')
    expect(wrapper.text()).not.toContain('Groq')
    wrapper.vm.selectProviderCategory('subscription')
    await nextTick()
    expect(wrapper.text()).toContain('Claude Code')
    expect(wrapper.text()).toContain('Codex')
    expect(wrapper.findAll('.sw-provider-name').map(item => item.text())).toEqual(['Claude Code', 'Codex', 'ChatGPT subscription'])
    expect(wrapper.text()).not.toContain('Claude subscription')
    wrapper.vm.selectWizardProvider('codex')
    wrapper.vm.ensureWizardProvider()
    wrapper.vm.step = 4
    await nextTick()
    vi.spyOn(useModelsStore(), 'fetchModelsForProvider').mockResolvedValue(true)
    vi.spyOn(useModelsStore(), 'getModelsForProvider').mockReturnValue([{ id: 'gpt' }])
    expect(wrapper.vm.canProceed).toBe(false)
    await wrapper.vm.onExternalChecked(true)
    await nextTick()
    expect(wrapper.vm.canProceed).toBe(true)
    expect(wrapper.vm.configStore.getProvider(wrapper.vm.wizardProviderId).type).toBe('codex')
  })
})

describe('first-run utility model for Claude Code', () => {
  it('offers the models the tool reports and saves the choice as the utility model', async () => {
    setActivePinia(createPinia())
    const wrapper = shallowMount(SetupWizard, { props: { visible: false }, global: { stubs: { teleport: true } } })
    await wrapper.setProps({ visible: true })
    await nextTick()
    const models = useModelsStore()
    vi.spyOn(models, 'fetchModelsForProvider').mockResolvedValue(true)
    vi.spyOn(models, 'getModelsForProvider').mockReturnValue([{ id: 'default' }, { id: 'sonnet' }, { id: 'haiku' }])
    const save = vi.spyOn(wrapper.vm.configStore, 'saveConfig').mockResolvedValue()
    wrapper.vm.selectProviderCategory('subscription')
    wrapper.vm.selectWizardProvider('claude_code')
    wrapper.vm.ensureWizardProvider()
    wrapper.vm.step = 4
    wrapper.vm.onExternalChecked(true)
    await vi.waitFor(() => expect(wrapper.vm.utilityModelId).toBe('haiku'))
    await nextTick()
    expect(wrapper.findAll('.sw-utility-select option').map(option => option.element.value)).toEqual(['default', 'sonnet', 'haiku'])
    await wrapper.vm.goNext()
    expect(save).toHaveBeenCalledWith(expect.objectContaining({
      utilityModel: { provider: wrapper.vm.wizardProviderId, model: 'haiku' },
      setupChatModel: 'default',
    }))
  })
})

describe('first-run configure step for subscriptions', () => {
  async function mountAtConfigure(type) {
    setActivePinia(createPinia())
    const wrapper = shallowMount(SetupWizard, { props: { visible: false }, global: { stubs: { teleport: true } } })
    await wrapper.setProps({ visible: true })
    await nextTick()
    wrapper.vm.selectProviderCategory(type === 'anthropic' ? 'api' : 'subscription')
    wrapper.vm.selectWizardProvider(type)
    wrapper.vm.ensureWizardProvider()
    wrapper.vm.step = 4
    await nextTick()
    return wrapper
  }

  it('asks for an API key only for API key providers', async () => {
    expect((await mountAtConfigure('anthropic')).vm.stepSubtitle).toContain('Enter your API key')
    for (const type of ['claude_code', 'codex', 'openai_chatgpt']) {
      expect((await mountAtConfigure(type)).vm.stepSubtitle).not.toContain('Enter your API key')
    }
  })

  it('preselects the cheapest model and names the tool default instead of calling it recommended', async () => {
    const wrapper = await mountAtConfigure('codex')
    const models = useModelsStore()
    vi.spyOn(models, 'fetchModelsForProvider').mockResolvedValue(true)
    vi.spyOn(models, 'getModelsForProvider').mockReturnValue([
      { id: 'default', name: 'Default (recommended)', description: 'Big 1', output_cost_per_token: 2e-5 },
      { id: 'big', name: 'Big', output_cost_per_token: 2e-5 },
      { id: 'small', name: 'Small', output_cost_per_token: 5e-7 },
    ])
    wrapper.vm.onExternalChecked(true)
    await vi.waitFor(() => expect(wrapper.vm.utilityModelId).toBe('small'))
    await nextTick()
    const labels = wrapper.findAll('.sw-utility-select option').map(option => option.text())
    expect(labels[0]).toContain('Big 1')
    expect(labels[0]).not.toContain('recommended')
    expect(labels[1]).toBe('Big')
    expect(labels[2]).toContain('cheapest')
  })
})

describe('first-run profile avatar', () => {
  it('defines the user on one page, with an avatar from the people category', async () => {
    setActivePinia(createPinia())
    const wrapper = shallowMount(SetupWizard, { props: { visible: false }, global: { stubs: { teleport: true } } })
    await wrapper.setProps({ visible: true })
    await nextTick()
    vi.spyOn(wrapper.vm.configStore, 'saveConfig').mockResolvedValue()
    wrapper.vm.selectProviderCategory('subscription')
    wrapper.vm.ensureWizardProvider()
    wrapper.vm.profileName = 'Sam'
    wrapper.vm.profileDescription = 'Designer, 30'
    wrapper.vm.step = 5
    await nextTick()
    expect(wrapper.find('.sw-avatar-preview').exists()).toBe(true)
    expect(wrapper.find('select').exists()).toBe(false)
    expect(wrapper.text()).toContain('Nickname')
    const avatar = wrapper.vm.profileAvatar
    expect(avatar).toMatch(/^featured:/)
    expect(wrapper.findAll('.sw-step-dot-group')).toHaveLength(5)
    const save = vi.spyOn(useAgentsStore(), 'saveAgent').mockResolvedValue()
    vi.spyOn(useAgentsStore(), 'loadAgents').mockResolvedValue()
    await wrapper.vm.saveProfile()
    expect(save).toHaveBeenCalledWith(expect.objectContaining({
      type: 'user', name: 'Sam', avatar, prompt: expect.stringContaining('Designer'),
    }))
  })
})

describe('first-run profile fields', () => {
  it('asks for free-form details instead of age and profession, and keeps the voice choice', async () => {
    setActivePinia(createPinia())
    const wrapper = shallowMount(SetupWizard, { props: { visible: false }, global: { stubs: { teleport: true } } })
    await wrapper.setProps({ visible: true })
    wrapper.vm.step = 5
    await nextTick()
    expect(wrapper.find('input[type="number"]').exists()).toBe(false)
    const placeholder = wrapper.find('textarea').attributes('placeholder')
    expect(placeholder.toLowerCase()).toContain('optional')
    expect(placeholder).not.toMatch(/age|gender|profession/i)
    expect(wrapper.findAll('.sw-voice-card').length).toBeGreaterThan(0)
    const picked = wrapper.findAll('.sw-voice-card')[1]
    await picked.trigger('click')
    wrapper.vm.profileName = 'Sam'
    const save = vi.spyOn(useAgentsStore(), 'saveAgent').mockResolvedValue()
    await wrapper.vm.saveProfile()
    expect(save.mock.calls[0][0].voiceId).toBe(wrapper.vm.selectedVoiceId)
  })
})

describe('first-run working folder for subscriptions', () => {
  async function mountAtProvider(isDir = true) {
    setActivePinia(createPinia())
    const createFolder = vi.fn().mockResolvedValue({ success: true })
    window.electronAPI = {
      getDataPath: vi.fn().mockResolvedValue({ dataPath: 'C:\\data' }),
      obsidian: { createFolder, isDirEmpty: vi.fn().mockResolvedValue({ isDir }) },
    }
    const wrapper = shallowMount(SetupWizard, { props: { visible: false }, global: { stubs: { teleport: true } } })
    const save = vi.spyOn(wrapper.vm.configStore, 'saveConfig').mockResolvedValue()
    await wrapper.setProps({ visible: true })
    wrapper.vm.step = 3
    await vi.waitFor(() => expect(wrapper.vm.workingFolder).toBe('C:\\data\\mywork'))
    return { wrapper, save, createFolder }
  }

  it('suggests a folder under the data folder, requires one and creates the suggestion', async () => {
    const { wrapper, save, createFolder } = await mountAtProvider()
    wrapper.vm.workingFolder = ''
    expect(wrapper.vm.canProceed).toBe(false)
    wrapper.vm.selectProviderCategory('api')
    expect(wrapper.vm.canProceed).toBe(true)
    wrapper.vm.selectProviderCategory('subscription')
    wrapper.vm.workingFolder = 'C:\\data\\mywork'
    await wrapper.vm.goNext()
    expect(createFolder).toHaveBeenCalledWith('C:\\data', 'mywork')
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ setupWorkingPath: 'C:\\data\\mywork' }))
    expect(wrapper.vm.step).toBe(4)
    delete window.electronAPI
  })

  it('stays on the page when the typed folder does not exist', async () => {
    const { wrapper, createFolder } = await mountAtProvider(false)
    wrapper.vm.workingFolder = 'C:\\missing'
    await wrapper.vm.goNext()
    expect(createFolder).not.toHaveBeenCalled()
    expect(wrapper.vm.step).toBe(3)
    expect(wrapper.vm.workingFolderError).toBeTruthy()
    delete window.electronAPI
  })
})

describe('first-run tour', () => {
  it('ends by showing built-in and external agents working together, and mentions wiki and graph', () => {
    setActivePinia(createPinia())
    const wrapper = shallowMount(SetupWizard, { props: { visible: false }, global: { stubs: { teleport: true } } })
    const steps = wrapper.vm.tourSteps
    expect(steps).toHaveLength(11)
    expect(steps.at(-1).route).toBe('/agents')
    expect(steps.at(-1).desc).toContain('Claude Code')
    expect(steps.at(-1).desc).toContain('Codex')
    const docs = steps.find(step => step.route === '/notes').desc
    expect(docs).toMatch(/wiki/i)
    expect(docs).toMatch(/graph/i)
  })
})

describe('first-run chat and utility models', () => {
  async function mountAt(type, models) {
    setActivePinia(createPinia())
    const wrapper = shallowMount(SetupWizard, { props: { visible: false }, global: { stubs: { teleport: true } } })
    await wrapper.setProps({ visible: true })
    await nextTick()
    vi.spyOn(useModelsStore(), 'fetchModelsForProvider').mockResolvedValue(true)
    vi.spyOn(useModelsStore(), 'getModelsForProvider').mockReturnValue(models)
    const save = vi.spyOn(wrapper.vm.configStore, 'saveConfig').mockResolvedValue()
    wrapper.vm.selectProviderCategory(type === 'qwen' ? 'api' : 'subscription')
    wrapper.vm.selectWizardProvider(type)
    wrapper.vm.ensureWizardProvider()
    wrapper.vm.step = 4
    await nextTick()
    return { wrapper, save }
  }

  it('asks a subscription for both models and explains each', async () => {
    const { wrapper, save } = await mountAt('claude_code', [{ id: 'default' }, { id: 'opus' }, { id: 'haiku' }])
    await wrapper.vm.onExternalChecked(true)
    await nextTick()
    expect(wrapper.find('.sw-chat-select').exists()).toBe(true)
    expect(wrapper.find('.sw-utility-select').exists()).toBe(true)
    expect(wrapper.text()).toContain('Chat / work model')
    wrapper.vm.chatModelId = ''
    expect(wrapper.vm.canProceed).toBe(false)
    wrapper.vm.chatModelId = 'opus'
    await wrapper.vm.goNext()
    expect(save).toHaveBeenCalledWith(expect.objectContaining({
      setupChatModel: 'opus', utilityModel: { provider: wrapper.vm.wizardProviderId, model: 'haiku' },
    }))
  })

  it('lets an API key provider use a different utility model from the chat model', async () => {
    const { wrapper, save } = await mountAt('qwen', [{ id: 'big' }, { id: 'small' }])
    wrapper.vm.selectedModelId = 'big'
    wrapper.vm.testResult = { ok: true }
    await nextTick()
    expect(wrapper.vm.utilityModelId).toBe('big')
    await wrapper.find('.sw-utility-select').setValue('small')
    await wrapper.vm.goNext()
    expect(save).toHaveBeenCalledWith(expect.objectContaining({
      setupChatModel: 'big', utilityModel: { provider: 'qwen', model: 'small' },
    }))
  })
})

describe('built-in assistant during the tour', () => {
  it('has its provider and chat model before the tour opens', async () => {
    setActivePinia(createPinia())
    const wrapper = shallowMount(SetupWizard, { props: { visible: false }, global: { stubs: { teleport: true } } })
    await wrapper.setProps({ visible: true })
    await nextTick()
    const agents = useAgentsStore()
    const apply = vi.spyOn(agents, 'applyWizardCapabilitiesToBuiltins').mockResolvedValue()
    vi.spyOn(agents, 'saveAgent').mockResolvedValue()
    const config = wrapper.vm.configStore
    vi.spyOn(config, 'saveConfig').mockImplementation(async patch => { Object.assign(config.config, patch) })
    wrapper.vm.selectProviderCategory('subscription')
    wrapper.vm.selectWizardProvider('claude_code')
    wrapper.vm.ensureWizardProvider()
    config.config.setupChatModel = 'opus'
    wrapper.vm.profileName = 'Sam'
    wrapper.vm.step = 5
    await wrapper.vm.goNext()
    expect(wrapper.vm.phase).toBe('tour')
    expect(apply).toHaveBeenCalledWith({ providerId: wrapper.vm.wizardProviderId, modelId: 'opus' })
  })
})
