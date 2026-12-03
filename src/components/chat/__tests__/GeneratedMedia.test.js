// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import GeneratedMedia from '../GeneratedMedia.vue'

vi.mock('../../../i18n/useI18n', () => ({ useI18n: () => ({ t: key => key }) }))

describe('generated media', () => {
  let wrapper
  afterEach(() => { wrapper?.unmount(); vi.unstubAllGlobals() })

  it('renders media, opens the image in a modal, and reveals its file', async () => {
    const showInFolder = vi.fn()
    vi.stubGlobal('electronAPI', undefined)
    window.electronAPI = { showInFolder }
    wrapper = mount(GeneratedMedia, { attachTo: document.body, props: { files: [
      { path: 'D:/work/dog.png', name: 'dog.png', mimeType: 'image/png', url: 'media://dog' },
      { path: 'D:/work/clip.mp4', name: 'clip.mp4', mimeType: 'video/mp4', url: 'media://clip' },
      { path: 'D:/work/song.mp3', name: 'song.mp3', mimeType: 'audio/mpeg', url: 'media://song' },
      { path: 'D:/work/report.pdf', name: 'report.pdf', mimeType: 'application/pdf' },
    ] } })
    expect(wrapper.find('video[controls]').attributes('src')).toBe('media://clip')
    expect(wrapper.find('audio[controls]').attributes('src')).toBe('media://song')
    expect(wrapper.findAll('.generated-file-player .image-folder')).toHaveLength(2)
    await wrapper.findAll('.generated-file-player .image-folder')[1].trigger('click')
    expect(showInFolder).toHaveBeenCalledWith('D:/work/song.mp3')
    expect(wrapper.text()).not.toContain('dog.png')
    expect(wrapper.find('.image-folder').attributes('aria-label')).toBe('common.openFolder')
    expect(wrapper.find('.image-folder svg').exists()).toBe(true)
    await wrapper.find('.image-folder').trigger('click')
    expect(showInFolder).toHaveBeenCalledWith('D:/work/dog.png')
    await wrapper.find('.image-button').trigger('click')
    await nextTick()
    expect(document.body.querySelector('dialog[open] .image-large').getAttribute('src')).toBe('media://dog')
    expect(document.body.querySelector('dialog').textContent).not.toContain('dog.png')
    document.body.querySelector('.close-button').click()
    await nextTick()
    expect(document.body.querySelector('dialog')).toBeNull()
    expect(wrapper.text()).toContain('report.pdf')
  })
})
