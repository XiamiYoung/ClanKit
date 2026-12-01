// @vitest-environment happy-dom
import { describe, it, expect, vi } from 'vitest'
import { shallowMount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { nextTick } from 'vue'
vi.mock('vue-router', () => ({ useRouter: () => ({ push: vi.fn() }) }))
import SetupWizard from '../SetupWizard.vue'

describe('first-run provider setup', () => {
  it('offers local agents and subscription providers and checks the selected tool', async () => {
    setActivePinia(createPinia())
    const wrapper = shallowMount(SetupWizard, { props: { visible: false }, global: { stubs: { teleport: true } } })
    wrapper.vm.step = 3
    await wrapper.setProps({ visible: true })
    wrapper.vm.step = 3
    await nextTick()
    wrapper.vm.selectProviderCategory('subscription')
    await nextTick()
    expect(wrapper.text()).toContain('Claude Code')
    expect(wrapper.text()).toContain('Codex')
    wrapper.vm.selectWizardProvider('codex')
    wrapper.vm.ensureWizardProvider()
    wrapper.vm.step = 4
    await nextTick()
    expect(wrapper.vm.canProceed).toBe(false)
    wrapper.vm.onExternalChecked(true)
    await nextTick()
    expect(wrapper.vm.canProceed).toBe(true)
    expect(wrapper.vm.configStore.getProvider(wrapper.vm.wizardProviderId).type).toBe('codex')
  })
})
