// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'

vi.mock('../../../i18n/useI18n', () => ({ useI18n: () => ({ t: key => key }) }))
vi.mock('../../../stores/config', () => ({
  useConfigStore: () => ({ config: { providers: [{ id: 'cx', type: 'codex' }, { id: 'an', type: 'anthropic' }] } }),
}))

import PermissionPrompt from '../PermissionPrompt.vue'
import ExternalSessionActions from '../ExternalSessionActions.vue'
import { runtimeMix, externalModelLabel } from '../../../utils/externalAgents'

const options = [
  { optionId: 'allow', name: 'Allow once', kind: 'allow_once' },
  { optionId: 'no', name: 'No, stop', kind: 'reject_once' },
]

describe('external members in chat', () => {
  it('renders ACP permission options', async () => {
    const seg = { type: 'permission', status: 'pending', toolName: 'Bash', command: 'ls', options }
    const wrapper = mount(PermissionPrompt, { props: { seg } })
    const buttons = wrapper.findAll('.perm-btn')
    expect(buttons.map(b => b.text())).toEqual(['Allow once', 'No, stop'])
    await buttons[1].trigger('click')
    expect(wrapper.emitted('choose')[0]).toEqual([seg, options[1]])
    expect(wrapper.find('.perm-actions').exists()).toBe(false)
    expect(wrapper.find('.badge-rejected').exists()).toBe(true)
  })

  it('keeps the ClanKit buttons for ClanKit tools', () => {
    const wrapper = mount(PermissionPrompt, { props: { seg: { type: 'permission', status: 'pending', toolName: 'execute_shell' } } })
    expect(wrapper.text()).toContain('chats.permissionAllowAll')
  })

  it('offers the session only when there is one', async () => {
    window.electronAPI = { external: { session: vi.fn().mockResolvedValue({ session: null }), openTerminal: vi.fn().mockResolvedValue({ success: false, error: 'no folder' }) } }
    const empty = mount(ExternalSessionActions, { props: { chatId: 'c', agentId: 'a' }, global: { directives: { tooltip: {} } } })
    await flushPromises()
    expect(empty.find('button').exists()).toBe(false)

    window.electronAPI.external.session.mockResolvedValue({ session: { command: 'codex resume x' } })
    const wrapper = mount(ExternalSessionActions, { props: { chatId: 'c', agentId: 'a' }, global: { directives: { tooltip: {} } } })
    await flushPromises()
    expect(wrapper.findAll('button')).toHaveLength(1)
    expect(wrapper.find('[data-test="copy-command"]').exists()).toBe(false)
    expect(wrapper.find('[data-test="open-terminal"]').attributes('aria-label')).toBe('external.openTerminal')
    await wrapper.find('[data-test="open-terminal"]').trigger('click')
    await flushPromises()
    expect(window.electronAPI.external.openTerminal).toHaveBeenCalledWith('c', 'a')
    expect(wrapper.text()).toContain('no folder')
  })

  it('tells all-external, mixed and builtin chats apart', () => {
    const agents = { x: { providerId: 'cx' }, b: { providerId: 'an' } }
    expect(externalModelLabel({ providerId: 'cx', modelId: 'small' })).toBe('Codex / small')
    const mix = ids => runtimeMix(ids, id => agents[id])
    expect([mix(['x']), mix(['x', 'b']), mix(['b']), mix([])]).toEqual(['all', 'mixed', 'none', 'none'])
  })
})
