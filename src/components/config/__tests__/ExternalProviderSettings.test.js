// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { reactive } from 'vue'

const providers = [
  { id: 'a', type: 'anthropic', apiKey: 'k' }, { id: 'o', type: 'openai', apiKey: 'k' },
  { id: 'p', type: 'openai_chatgpt', apiKey: 'k' }, { id: 'empty', type: 'openai' },
]
vi.mock('../../../stores/config', () => ({
  useConfigStore: () => ({ config: { providers }, activeProviders: ['a', 'o', 'p'], getProviderDisplayName: p => p.id }),
}))
vi.mock('../../../i18n/useI18n', () => ({ useI18n: () => ({ t: key => key }) }))

import ExternalProviderSettings from '../ExternalProviderSettings.vue'

const values = (wrapper, name) => wrapper.find(`[data-test="${name}"]`).findAll('option').map(option => option.element.value)
const open = (type, settings = {}) => {
  const provider = reactive({ id: type, type, settings })
  return { provider, wrapper: mount(ExternalProviderSettings, { props: { provider } }) }
}

describe('external provider settings', () => {
  beforeEach(() => {
    window.electronAPI = { external: { probe: vi.fn().mockResolvedValue({ success: true, found: true, path: 'C:/tools/codex.exe', modes: [{ id: 'read-only', name: 'Read only' }], models: [] }) } }
  })

  it('offers what the tool reports and only compatible sources, and stores the choices', async () => {
    const { provider, wrapper } = open('codex')
    await flushPromises()
    expect(window.electronAPI.external.probe).toHaveBeenCalledWith('codex', { executablePath: '' })
    expect(values(wrapper, 'source')).toEqual(['', 'o'])
    expect(values(wrapper, 'mode')).toEqual(['', 'read-only'])
    expect(wrapper.find('[data-test="mode-hint"]').exists()).toBe(true)
    await wrapper.find('[data-test="mode"]').setValue('read-only')
    await wrapper.find('[data-test="source"]').setValue('o')
    expect(provider.settings).toMatchObject({ mode: 'read-only', sourceProviderId: 'o' })
  })

  it('lists Anthropic sources for Claude Code and gives no Codex hint', async () => {
    const { wrapper } = open('claude_code')
    await flushPromises()
    expect(values(wrapper, 'source')).toEqual(['', 'a'])
    expect(wrapper.find('[data-test="mode-hint"]').exists()).toBe(false)
  })

  it('keeps a saved mode and says why the tool cannot be reached, then checks a typed path', async () => {
    window.electronAPI.external.probe.mockResolvedValueOnce({ success: false, found: false, error: 'Codex was not found' })
    const { provider, wrapper } = open('codex', { mode: 'agent' })
    await flushPromises()
    expect(wrapper.text()).toContain('Codex was not found')
    expect(values(wrapper, 'mode')).toEqual(['', 'agent'])
    await wrapper.find('[data-test="program"]').setValue('C:/tools/codex.exe')
    await flushPromises()
    expect(provider.settings.executablePath).toBe('C:/tools/codex.exe')
    expect(window.electronAPI.external.probe).toHaveBeenLastCalledWith('codex', { executablePath: 'C:/tools/codex.exe' })
  })
})
