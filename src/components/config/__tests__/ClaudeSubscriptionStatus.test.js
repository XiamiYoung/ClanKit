// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import ClaudeSubscriptionStatus from '../ClaudeSubscriptionStatus.vue'
vi.mock('../../../stores/config', () => ({ useConfigStore: () => ({ config: { providers: [] }, saveConfig: vi.fn().mockResolvedValue() }) }))
vi.mock('../../../i18n/useI18n', () => ({ useI18n: () => ({ t: key => key }) }))
describe('ClaudeSubscriptionStatus', () => {
  beforeEach(() => { window.electronAPI = { claudeSubscriptionPreflight: vi.fn(), claudeSubscriptionTestMessage: vi.fn() } })
  it('checks login without sending a model message', async () => {
    window.electronAPI.claudeSubscriptionPreflight.mockResolvedValue({ success: true, executablePath: '/c', version: '2', subscriptionType: 'Plan' })
    const wrapper = mount(ClaudeSubscriptionStatus, { props: { provider: { id: 'p', model: 'm', settings: {} } } })
    await wrapper.findAll('button').find(b => b.text() === 'claudeSubscription.check').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('/c · 2 · Plan')
    expect(window.electronAPI.claudeSubscriptionTestMessage).not.toHaveBeenCalled()
  })
  it('displays test and overage only after an explicit click', async () => {
    window.electronAPI.claudeSubscriptionTestMessage.mockResolvedValue({ success: true, text: 'OK', overage: true })
    const wrapper = mount(ClaudeSubscriptionStatus, { props: { provider: { id: 'p', model: 'm', settings: {} } } })
    await wrapper.findAll('button').find(b => b.text() === 'claudeSubscription.test').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('claudeSubscription.overage')
  })
})
