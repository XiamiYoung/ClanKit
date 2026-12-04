// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { subscriptionUsage, refreshSubscriptionUsage } from '../../../composables/subscriptionUsage'
import SubscriptionUsage from '../SubscriptionUsage.vue'

vi.mock('../../../i18n/useI18n', () => ({ useI18n: () => ({ t: (key, values) => values ? `${values.fiveHour} ${values.weekly}` : key }) }))

describe('SubscriptionUsage', () => {
  it('shows only the ring, with remaining values that follow a refresh', async () => {
    window.electronAPI = { external: { subscriptionUsage: vi.fn().mockResolvedValueOnce({ success: true, fiveHour: 80, weekly: 60 }).mockResolvedValueOnce({ success: true, fiveHour: 70, weekly: 50 }) } }
    const wrapper = mount(SubscriptionUsage, { props: { providerId: 'usage-test', name: 'Codex' }, global: { directives: { tooltip: {} } } })
    await flushPromises()
    const label = () => wrapper.get('svg').attributes('aria-label')
    expect(wrapper.text()).toBe('')
    expect(label()).toContain('80% 60%')
    await refreshSubscriptionUsage('usage-test', true)
    await flushPromises()
    expect(label()).toContain('70% 50%')
    expect(wrapper.get('.outer .progress').attributes('stroke-dasharray')).toBe('70 100')
    wrapper.unmount()
    delete subscriptionUsage['usage-test']
  })
})
