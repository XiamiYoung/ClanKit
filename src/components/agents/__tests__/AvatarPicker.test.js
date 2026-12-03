// @vitest-environment happy-dom
import { describe, it, expect } from 'vitest'
import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import AvatarPicker from '../AvatarPicker.vue'
import { FEATURED_PEOPLE_AVATARS, getAvatarDataUri } from '../agentAvatars'

describe('featured avatar picker', () => {
  it('offers the young man once and shows no names under the avatars', () => {
    setActivePinia(createPinia())
    const wrapper = mount(AvatarPicker)
    const ids = FEATURED_PEOPLE_AVATARS.map(avatar => avatar.id)
    expect(ids.filter(id => id.startsWith('featured:person-young-man'))).toEqual(['featured:person-young-man'])
    expect(wrapper.findAll('.avpicker-item').length).toBe(ids.length)
    expect(wrapper.find('.avpicker-grid').text()).toBe('')
  })

  it('still draws the removed portrait for anyone who already chose it', () => {
    expect(getAvatarDataUri('featured:person-young-man-main')).toBeTruthy()
    expect(getAvatarDataUri('featured:person-young-man-main')).not.toBe(getAvatarDataUri('featured:unknown'))
  })
})
