// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import ImageViewer from '../ImageViewer.vue'

vi.mock('../../../i18n/useI18n', () => ({ useI18n: () => ({ t: key => key }) }))

describe('ImageViewer', () => {
  let wrapper
  afterEach(() => wrapper?.unmount())

  const wheel = deltaY => document.body.querySelector('.image-stage')
    .dispatchEvent(new WheelEvent('wheel', { deltaY, bubbles: true, cancelable: true }))
  const transform = () => document.body.querySelector('.image-large').style.transform

  it('zooms with the wheel and starts over for another image', async () => {
    wrapper = mount(ImageViewer, { attachTo: document.body, props: { src: 'data:image/png;base64,AA' } })
    await nextTick()
    expect(transform()).toContain('scale(1)')
    wheel(-400)
    await nextTick()
    expect(Number(/scale\((.+)\)/.exec(transform())[1])).toBeGreaterThan(1)
    for (let i = 0; i < 20; i++) wheel(1000)
    await nextTick()
    expect(transform()).toContain('scale(0.2)')
    await wrapper.setProps({ src: 'data:image/png;base64,BB' })
    await nextTick()
    expect(transform()).toContain('scale(1)')
  })

  it('stays centered when zoomed with the pointer off to one side', async () => {
    wrapper = mount(ImageViewer, { attachTo: document.body, props: { src: 'data:image/png;base64,AA' } })
    await nextTick()
    document.body.querySelector('.image-stage').dispatchEvent(new WheelEvent('wheel', { deltaY: -800, clientX: 900, clientY: 50, bubbles: true, cancelable: true }))
    await nextTick()
    expect(transform()).toContain('translate(0px, 0px)')
  })

  it('closes on Escape and background clicks, but not image clicks', async () => {
    wrapper = mount(ImageViewer, { attachTo: document.body, props: { src: 'data:image/png;base64,AA' } })
    await nextTick()
    const dialog = document.body.querySelector('.image-dialog')
    document.body.querySelector('.image-large').click()
    expect(wrapper.emitted('close')).toBeUndefined()
    document.body.querySelector('.image-stage').click()
    expect(wrapper.emitted('close')).toHaveLength(1)
    dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    expect(wrapper.emitted('close')).toHaveLength(2)
    dialog.click()
    expect(wrapper.emitted('close')).toHaveLength(3)
    document.body.querySelector('.close-button').click()
    expect(wrapper.emitted('close')).toHaveLength(4)
  })
})
