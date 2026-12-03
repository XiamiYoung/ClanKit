// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { reactive } from 'vue'

const providers = [
  { id: 'a', type: 'anthropic', apiKey: 'k' }, { id: 'o', type: 'openai', apiKey: 'k' },
  { id: 'p', type: 'openai_chatgpt', apiKey: 'k' }, { id: 'empty', type: 'openai' },
]
vi.mock('../../../stores/config', () => ({
  useConfigStore: () => ({ config: { providers }, activeProviders: ['a', 'o', 'p'], getProviderDisplayName: p => p.id, saveConfig: vi.fn().mockResolvedValue() }),
}))
vi.mock('../../../i18n/useI18n', () => ({ useI18n: () => ({ t: key => key }) }))

import ExternalProviderSettings from '../ExternalProviderSettings.vue'

const DETECTED = { success: true, found: true, path: 'C:/npm/bin/codex.exe', folder: 'C:/npm/bin' }
const open = (type, settings = {}, props = {}) => {
  const provider = reactive({ id: type, type, settings })
  return {
    provider,
    wrapper: mount(ExternalProviderSettings, {
      props: { provider, ...props },
      global: { stubs: { AppTooltip: { template: '<span><slot /></span>' } } },
    }),
  }
}
const click = async (wrapper, name) => {
  wrapper.find(`[data-test="${name}"]`).element.click()
  await flushPromises()
}
const programInput = wrapper => wrapper.find('[data-test="program"]')

describe('external provider settings', () => {
  beforeEach(() => {
    window.electronAPI = {
      showInFolder: vi.fn(),
      obsidian: { pickFolder: vi.fn().mockResolvedValue('D:/tools') },
      external: {
        locate: vi.fn(async (_id, { executablePath }) => executablePath ? { success: true, found: true, path: `${executablePath}/codex.exe`, folder: executablePath } : DETECTED),
        probe: vi.fn().mockResolvedValue({ success: true, found: true, path: 'C:/tools/codex.exe', modes: [], models: [] }),
        test: vi.fn().mockResolvedValue({ success: true, text: 'OK' }),
      },
    }
  })

  it.each(['claude_code', 'codex'])('does not show mode or model source for %s', async type => {
    const { wrapper } = open(type, { mode: 'read-only', sourceProviderId: 'o' })
    await flushPromises()
    expect(wrapper.find('[data-test="source"]').exists()).toBe(false)
    expect(wrapper.find('[data-test="mode"]').exists()).toBe(false)
  })

  it.each(['claude_code', 'codex'])('tests %s without overriding tool settings', async type => {
    const { wrapper } = open(type, { mode: 'read-only', sourceProviderId: type === 'codex' ? 'o' : 'a', executablePath: 'C:/tool.exe' })
    await flushPromises()
    await click(wrapper, 'test')
    expect(window.electronAPI.external.test).toHaveBeenCalledWith(type === 'codex' ? 'codex' : 'claude-code', { executablePath: 'C:/tool.exe' })
    expect(wrapper.text()).toContain('external.testSuccess')
  })

  it('has no check button and no found label', async () => {
    const { wrapper } = open('codex', { executablePath: 'C:/tools' })
    await flushPromises()
    expect(wrapper.find('[data-test="check"]').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('external.found')
  })

  it('searches for a missing path by itself and fills it in', async () => {
    const { provider, wrapper } = open('codex')
    await flushPromises()
    expect(provider.settings.executablePath).toBe('C:/npm/bin')
    expect(programInput(wrapper).element.value).toBe('C:/npm/bin')
    expect(window.electronAPI.external.probe).not.toHaveBeenCalled()
  })

  it('runs nothing when a path is already set', async () => {
    open('codex', { executablePath: 'D:/old' })
    await flushPromises()
    expect(window.electronAPI.external.locate).not.toHaveBeenCalled()
    expect(window.electronAPI.external.probe).not.toHaveBeenCalled()
  })

  it('says so when the search finds nothing', async () => {
    window.electronAPI.external.locate.mockResolvedValue({ success: true, found: false })
    const { provider, wrapper } = open('codex')
    await flushPromises()
    expect(provider.settings.executablePath).toBeUndefined()
    expect(wrapper.text()).toContain('external.programNotFound')
  })

  it('checks the tool where asked to, such as in the setup wizard', async () => {
    const { wrapper } = open('codex', {}, { autoCheck: true })
    await flushPromises()
    expect(window.electronAPI.external.probe).toHaveBeenLastCalledWith('codex', { executablePath: 'C:/npm/bin' })
    expect(wrapper.emitted('checked').at(-1)).toEqual([true])
  })

  it('says why the tool cannot be reached during that check', async () => {
    window.electronAPI.external.probe.mockResolvedValue({ success: false, found: false, error: 'Codex was not found' })
    const { wrapper } = open('codex', { executablePath: 'D:/old' }, { autoCheck: true })
    await flushPromises()
    expect(wrapper.text()).toContain('Codex was not found')
    expect(wrapper.emitted('checked').at(-1)).toEqual([false])
  })

  it('saves a chosen folder', async () => {
    const { provider, wrapper } = open('codex', { executablePath: 'D:/old' })
    await flushPromises()
    await click(wrapper, 'pick-folder')
    expect(provider.settings.executablePath).toBe('D:/tools')
    expect(programInput(wrapper).element.value).toBe('D:/tools')
  })

  it('says so when the chosen folder does not hold the program', async () => {
    window.electronAPI.external.locate.mockResolvedValue({ success: true, found: false, path: null, folder: null })
    const { wrapper } = open('codex', { executablePath: 'D:/old' })
    await flushPromises()
    await click(wrapper, 'pick-folder')
    expect(wrapper.text()).toContain('external.programMissing')
  })

  it('searches again on request and fills in what it finds', async () => {
    const { provider, wrapper } = open('codex', { executablePath: 'D:/old' })
    await flushPromises()
    await click(wrapper, 'find-program')
    expect(provider.settings.executablePath).toBe('C:/npm/bin')
  })

  it('keeps the chosen folder when a manual search finds nothing', async () => {
    const { provider, wrapper } = open('codex', { executablePath: 'D:/old' })
    await flushPromises()
    window.electronAPI.external.locate.mockResolvedValue({ success: true, found: false })
    await click(wrapper, 'find-program')
    expect(provider.settings.executablePath).toBe('D:/old')
    expect(wrapper.text()).toContain('external.programNotFound')
  })

  it('opens the shown folder and accepts a typed path', async () => {
    const { provider, wrapper } = open('codex', { executablePath: 'D:/old' })
    await flushPromises()
    await click(wrapper, 'open-folder')
    expect(window.electronAPI.showInFolder).toHaveBeenCalledWith('D:/old')
    await programInput(wrapper).setValue('C:/tools')
    await flushPromises()
    expect(provider.settings.executablePath).toBe('C:/tools')
  })

  it.each([
    ['success', { success: true, text: 'OK' }, 'external.testSuccess'],
    ['error', { success: false, error: 'Not signed in' }, 'Not signed in'],
  ])('marks a test result as %s', async (state, reply, text) => {
    window.electronAPI.external.test.mockResolvedValue(reply)
    const { wrapper } = open('codex', { executablePath: 'D:/old' })
    await flushPromises()
    await click(wrapper, 'test')
    const result = wrapper.find('[data-test="test-result"]')
    expect(result.classes()).toContain(state)
    expect(result.text()).toContain(text)
  })
})
