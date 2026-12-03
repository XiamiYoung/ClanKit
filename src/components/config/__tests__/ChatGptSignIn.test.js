// @vitest-environment happy-dom
import { describe, it, expect, vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
vi.mock('../../../i18n/useI18n', () => ({ useI18n: () => ({ t: key => key }) }))
import ChatGptSignIn from '../ChatGptSignIn.vue'
describe('ChatGPT sign in', () => {
  it('sets the provider reference after authorization succeeds', async () => {
    const provider = { id: 'p', apiKey: '', baseURL: 'https://example.test/v1', settings: { authBaseURL: 'https://auth.example.test' } }
    window.electronAPI = { chatgpt: { status: vi.fn(async () => ({ signedIn: false })), loginStart: vi.fn(async () => ({ success: true, url: 'https://example.test' })), loginWait: vi.fn(async () => ({ success: true, email: 'user@example.test' })), loginCancel: vi.fn() } }
    const wrapper = mount(ChatGptSignIn, { props: { provider } })
    await flushPromises()
    await wrapper.find('button').trigger('click')
    await flushPromises()
    expect(window.electronAPI.chatgpt.loginStart).toHaveBeenCalledWith({ providerId: 'p', authBaseURL: 'https://auth.example.test', resource: 'https://example.test/v1', openBrowser: true })
    expect(provider.apiKey).toBe('chatgpt-oauth:p')
    expect(wrapper.emitted('signed-in')).toHaveLength(1)
  })
  it('leaves the provider signed out when authorization fails', async () => {
    const provider = { id: 'p', apiKey: '', baseURL: 'https://example.test/v1', settings: { authBaseURL: 'https://auth.example.test' } }
    window.electronAPI = { chatgpt: { status: vi.fn(async () => ({ signedIn: false })), loginStart: vi.fn(async () => ({ success: true, url: 'https://example.test' })), loginWait: vi.fn(async () => ({ success: false, error: 'denied' })), loginCancel: vi.fn() } }
    const wrapper = mount(ChatGptSignIn, { props: { provider } })
    await flushPromises(); await wrapper.find('button').trigger('click'); await flushPromises()
    expect(provider.apiKey).toBe('')
    expect(wrapper.text()).toContain('denied')
  })
})
