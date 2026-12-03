// @vitest-environment happy-dom
import { describe, it, expect, vi } from 'vitest'
vi.mock('../stores/config', () => ({ useConfigStore: () => ({ language: 'en' }) }))
import { useI18n } from './useI18n'

describe('translation lookup', () => {
  it('checks missing error keys without logging a warning', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const { has } = useI18n()
      expect(has('chats.error_adapter_crashed')).toBe(false)
      expect(has('chats.error_no_working_folder')).toBe(true)
      expect(warn).not.toHaveBeenCalled()
    } finally { warn.mockRestore() }
  })
})
