// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import SubscriptionUsageRing from '../SubscriptionUsageRing.vue'

describe('SubscriptionUsageRing', () => {
  it('draws remaining percentages and colors them by what is left', () => {
    const wrapper = mount(SubscriptionUsageRing, { props: { fiveHour: 80, weekly: 10, label: 'Usage' } })
    expect(wrapper.get('.outer .progress').attributes('stroke-dasharray')).toBe('80 100')
    expect(wrapper.get('.inner .progress').attributes('stroke-dasharray')).toBe('10 100')
    expect(wrapper.get('.outer').attributes('style')).toContain('--ring-color: #22b35e')
    expect(wrapper.get('.inner').attributes('style')).toContain('--ring-color: #ef5350')
  })

  it('shows the middle range in amber', () => {
    const wrapper = mount(SubscriptionUsageRing, { props: { fiveHour: 69, weekly: 20, label: 'Usage' } })
    expect(wrapper.findAll('.ring').map(ring => ring.attributes('style'))).toEqual(['--ring-color: #f5a524;', '--ring-color: #f5a524;'])
  })

  it('does not render a value for unknown usage', () => {
    const wrapper = mount(SubscriptionUsageRing, { props: { label: 'Unavailable' } })
    expect(wrapper.findAll('.track')).toHaveLength(2)
    expect(wrapper.find('.progress').exists()).toBe(false)
    expect(wrapper.find('.liquid').exists()).toBe(false)
  })

  it('renders each provider independently', () => {
    const wrapper = mount({
      components: { SubscriptionUsageRing },
      template: '<div><SubscriptionUsageRing :five-hour="50" :weekly="50" label="a" /><SubscriptionUsageRing :five-hour="50" :weekly="50" label="b" /></div>',
    })
    expect(wrapper.findAll('.progress')).toHaveLength(4)
  })

  it('places the provider logo inside the inner ring', () => {
    for (const providerType of ['codex', 'claude_code']) {
      const wrapper = mount(SubscriptionUsageRing, { props: { label: 'Usage', providerType } })
      expect(wrapper.get('image').attributes()).toMatchObject({ x: '14', y: '14', width: '12', height: '12' })
    }
  })
})
