// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import NativeSourceList from '../NativeSourceList.vue'

vi.mock('../../../i18n/useI18n', () => ({ useI18n: () => ({ t: key => key }) }))

const bridge = result => {
  const nativeSources = vi.fn(typeof result === 'function' ? result : async () => result)
  window.electronAPI = { external: { nativeSources } }
  return nativeSources
}
const render = props => mount(NativeSourceList, {
  props: { providerId: 'cx', kind: 'mcp', enabled: true, ...props },
  global: { stubs: { AppButton: { template: '<button class="refresh"><slot /></button>' } } },
})

afterEach(() => { delete window.electronAPI })

describe('NativeSourceList', () => {
  it('shows loading, then every server with its status', async () => {
    const request = bridge({ success: true, mcp: { state: 'ok', servers: [{ name: 'linear', status: 'needs-auth' }] }, skills: { state: 'ok', names: [] } })
    const wrapper = render()
    expect(wrapper.text()).toContain('external.nativeLoading')
    await flushPromises()
    expect(wrapper.text()).toContain('linear')
    expect(wrapper.text()).toContain('external.mcpStatus.needsAuth')
    expect(request).toHaveBeenCalledWith('cx', { nativeMcp: true, nativeSkills: false })
  })

  it('says a source is off without asking the tool', async () => {
    const request = bridge({ success: true })
    const wrapper = render({ kind: 'skills', enabled: false })
    await flushPromises()
    expect(wrapper.text()).toContain('external.nativeOff')
    expect(request).not.toHaveBeenCalled()
  })

  it.each([
    ['unknown', { success: true, skills: { state: 'unknown', names: [] } }, 'external.nativeUnknown'],
    ['failed', { success: false, error: 'not signed in' }, 'external.nativeFailed'],
    ['empty', { success: true, skills: { state: 'ok', names: [] } }, 'external.nativeEmpty'],
  ])('distinguishes the %s state', async (_name, response, message) => {
    bridge(response)
    const wrapper = render({ kind: 'skills' })
    await flushPromises()
    expect(wrapper.text()).toContain(message)
  })

  it('refreshes on request and ignores an answer for an earlier provider', async () => {
    let finishFirst
    const request = bridge(providerId => providerId === 'cx'
      ? new Promise(resolve => { finishFirst = resolve })
      : Promise.resolve({ success: true, skills: { state: 'ok', names: ['fresh'] } }))
    const wrapper = render({ kind: 'skills' })
    await wrapper.setProps({ providerId: 'cc' })
    await flushPromises()
    finishFirst({ success: true, skills: { state: 'ok', names: ['stale'] } })
    await flushPromises()
    expect(wrapper.text()).toContain('fresh')
    expect(wrapper.text()).not.toContain('stale')
    await wrapper.find('.refresh').element.click()
    await flushPromises()
    expect(request).toHaveBeenCalledTimes(3)
  })
})
