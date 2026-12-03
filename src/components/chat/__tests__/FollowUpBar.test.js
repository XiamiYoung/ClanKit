// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { ref } from 'vue'

vi.mock('../../../i18n/useI18n', () => ({ useI18n: () => ({ t: (key, params) => (params ? `${key}:${Object.values(params).join(',')}` : key) }) }))

import FollowUpBar from '../FollowUpBar.vue'

function render(state, extra = {}) {
  const followUps = {
    notice: ref(''), view: () => ({ countdown: null, pending: [], queue: [], ...state }),
    canSteer: () => true, choices: () => [{ id: 'x', name: 'Cody' }, { id: 'y', name: 'Clara' }],
    steer: vi.fn(), queue: vi.fn(), cancel: vi.fn(), edit: vi.fn(), remove: vi.fn(), ...extra,
  }
  const wrapper = mount(FollowUpBar, { props: { followUps, chatId: 'c' }, global: { directives: { tooltip: {} } } })
  return { followUps, wrapper, click: name => wrapper.find(`[data-test="${name}"]`).trigger('click') }
}

describe('the bar for messages sent while a reply runs', () => {
  it('is hidden when nothing waits', () => {
    expect(render({}).wrapper.find('.fu-bar').exists()).toBe(false)
  })

  it('counts down with steer, queue and cancel', async () => {
    const { wrapper, followUps, click } = render({ countdown: { id: 'm', text: 'one file', remaining: 4, choosing: false } })
    expect(wrapper.text()).toContain('chats.steerCountdown:4')
    expect(wrapper.find('[data-test="steer"]').text()).toBe('chats.steerSeconds:4')
    await click('steer'); await click('queue'); await click('cancel')
    expect(followUps.steer).toHaveBeenCalledWith('c', 'm')
    expect(followUps.queue).toHaveBeenCalledWith('c', 'm')
    expect(followUps.cancel).toHaveBeenCalledWith('c')
  })

  it('lets the user pick one of several members', async () => {
    const { wrapper, followUps } = render({ countdown: { id: 'm', text: 'stop', remaining: null, choosing: true } })
    const members = wrapper.findAll('[data-test="steer-member"]')
    expect(members.map(button => button.text())).toEqual(['Cody', 'Clara'])
    await members[1].trigger('click')
    expect(followUps.steer).toHaveBeenCalledWith('c', 'm', ['y'])
  })

  it('edits and deletes queued messages, and disables steering when it cannot apply', async () => {
    const { wrapper, followUps, click } = render({ queue: [{ id: 'q', text: 'later' }] }, { canSteer: () => false })
    expect(wrapper.find('[data-test="steer"]').attributes('disabled')).toBeDefined()
    await click('edit'); await click('remove')
    expect(followUps.edit).toHaveBeenCalledWith('c', 'q')
    expect(followUps.remove).toHaveBeenCalledWith('c', 'q')
  })
})
