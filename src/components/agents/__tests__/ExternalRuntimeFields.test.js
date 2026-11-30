// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'

const configStore = {
  config: { providers: [{ id: 'a', type: 'anthropic' }, { id: 'o', type: 'openai' }, { id: 'p', type: 'openai_chatgpt' }], externalAgents: {} },
  activeProviders: ['a', 'o', 'p'],
  getProviderDisplayName: provider => provider.id,
  saveConfig: vi.fn(async patch => { Object.assign(configStore.config, patch) }),
}
vi.mock('../../../stores/config', () => ({ useConfigStore: () => configStore }))
vi.mock('../../../stores/models', () => ({ useModelsStore: () => ({ getModelsForProvider: () => [] }) }))
vi.mock('../../../i18n/useI18n', () => ({ useI18n: () => ({ t: key => key }) }))

import ExternalRuntimeFields from '../ExternalRuntimeFields.vue'

const values = (wrapper, name) => wrapper.find(`[data-test="${name}"]`).findAll('option').map(option => option.element.value)

describe('driver settings', () => {
  beforeEach(() => {
    configStore.saveConfig.mockClear()
    configStore.config.externalAgents = {}
    window.electronAPI = { external: { probe: vi.fn().mockResolvedValue({ success: true, found: true, modes: [{ id: 'agent', name: 'Agent' }], models: [{ id: 'small', name: 'Small' }] }) } }
  })

  it('lists what the tool offers and only compatible providers', async () => {
    const wrapper = mount(ExternalRuntimeFields, { props: { runtime: 'codex' } })
    await flushPromises()
    expect(values(wrapper, 'source')).toEqual(['', 'o'])
    expect(values(wrapper, 'mode')).toEqual(['', 'agent'])
    expect(values(wrapper, 'model')).toEqual(['', 'small'])
    expect(wrapper.find('[data-test="program"]').exists()).toBe(false)
    expect(wrapper.find('[data-test="mode-hint"]').exists()).toBe(true)
    await wrapper.setProps({ runtime: 'claude-code' })
    expect(wrapper.find('[data-test="mode-hint"]').exists()).toBe(false)
    expect(values(wrapper, 'source')).toEqual(['', 'a'])
  })

  it('asks for the program path when the tool is not found, then asks the tool again', async () => {
    window.electronAPI.external.probe.mockResolvedValueOnce({ success: false, found: false, error: 'Codex was not found' })
    const wrapper = mount(ExternalRuntimeFields, { props: { runtime: 'codex' } })
    await flushPromises()
    await wrapper.find('[data-test="program"]').setValue('C:/tools/codex.exe')
    await flushPromises()
    expect(configStore.saveConfig).toHaveBeenCalledWith({ externalAgents: { codex: { executablePath: 'C:/tools/codex.exe' } } })
    expect(window.electronAPI.external.probe).toHaveBeenCalledTimes(2)
    expect(values(wrapper, 'mode')).toEqual(['', 'agent'])
  })
})
