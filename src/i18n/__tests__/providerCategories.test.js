import { describe, expect, it } from 'vitest'
import { en, zh } from '../index'

describe('provider category translations', () => {
  it('contains readable Chinese labels and descriptions', () => {
    expect(zh.providerCategories.category).toBe('提供商分类')
    expect(en.providerCategories.subscription).toBe('Subscription')
    expect(en.providerCategories.api).toBe('API Key')
    expect(zh.providerCategories.subscription).toBe('订阅')
    expect(zh.providerCategories.api).toBe('API Key')
    for (const key of Object.keys(en.providerCategories)) {
      expect(zh.providerCategories[key]).toBeTruthy()
      expect(zh.providerCategories[key]).not.toMatch(/\?{2,}|\uFFFD/)
    }
    expect(zh.providerCategories.claudeCodeNote).toContain('透传给本机的 Claude Code。')
    expect(zh.providerCategories.codexNote).toContain('透传给本机的 Codex。')
    expect(zh.chatgpt.pickerNote).toContain('通过 API 调用')
    expect(zh.chatgpt.pickerNote).toContain('无需安装 Codex')
  })
})
