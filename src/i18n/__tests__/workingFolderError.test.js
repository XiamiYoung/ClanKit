import { describe, expect, it } from 'vitest'
import { en, zh } from '../index'

describe('working folder errors', () => {
  it('explains how to fix a missing or invalid working folder in both languages', () => {
    expect(en.chats.error_no_working_folder).toContain('chat settings')
    expect(zh.chats.error_no_working_folder).toContain('聊天设置 → 常规')
    expect(zh.chats.error_no_working_folder).not.toMatch(/\?{2,}|\uFFFD/)
  })
})
