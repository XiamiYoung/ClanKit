// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { subscriptionUsage, refreshSubscriptionUsage } from '../../../composables/subscriptionUsage'
import SubscriptionUsage from '../SubscriptionUsage.vue'

vi.mock('../../../i18n/useI18n', () => ({ useI18n: () => ({ t: (key, values) => values ? `${values.fiveHour} ${values.weekly} ${values.fiveHourReset} ${values.weeklyReset}` : key }) }))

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

  it('omits timezone labels from ISO and provider-formatted reset times', () => {
    subscriptionUsage['reset-test'] = { fiveHour: 80, weekly: 60, fiveHourReset: '2026-12-07T12:00:00Z', weeklyReset: 'Dec 6, 6pm (Asia/Shanghai)' }
    const wrapper = mount(SubscriptionUsage, { props: { providerId: 'reset-test', name: 'Codex' }, global: { directives: { tooltip: {} } } })
    const label = wrapper.get('svg').attributes('aria-label')
    const localTime = new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date('2026-12-07T12:00:00Z'))
    expect(label).toContain(localTime)
    expect(label).toContain('Dec 6, 6pm')
    expect(label).not.toContain('Asia/Shanghai')
    expect(label).not.toContain(`(${Intl.DateTimeFormat().resolvedOptions().timeZone})`)
    wrapper.unmount()
    delete subscriptionUsage['reset-test']
  })
})
