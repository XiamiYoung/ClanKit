import { describe, it, expect } from 'vitest'

const { resolveReplyLanguage, recentUserTexts } = require('../replyLanguage')

describe('resolveReplyLanguage', () => {
  it('follows an English message in a Chinese app', () => {
    expect(resolveReplyLanguage(['Can you summarize this meeting for me?'], 'zh')).toBe('latin')
  })

  it('follows a Chinese message with English terms in an English app', () => {
    expect(resolveReplyLanguage(['帮我看一下这个 AWS Lambda 函数为什么超时'], 'en')).toBe('zh')
  })

  it('treats an English request quoting a few Chinese characters as English', () => {
    expect(resolveReplyLanguage(['Please translate 你好 into French for me'], 'zh')).toBe('latin')
  })

  it('recognises Japanese and Korean', () => {
    expect(resolveReplyLanguage(['この文書を要約してください'], 'en')).toBe('ja')
    expect(resolveReplyLanguage(['이 문서를 요약해 주세요'], 'en')).toBe('ko')
  })

  it('ignores code, links, paths and @mentions', () => {
    expect(resolveReplyLanguage(['@Coder\n```js\nconst answer = compute(values)\n```\nhttps://example.com/a/b C:\\work\\notes.md'], 'zh')).toBe('zh')
  })

  it('looks at earlier messages when the latest one is too short to tell', () => {
    expect(resolveReplyLanguage(['ok', '请继续整理这份周报'], 'en')).toBe('zh')
  })

  it('uses the short message when nothing earlier is more telling', () => {
    expect(resolveReplyLanguage(['hello'], 'zh')).toBe('latin')
  })

  it('falls back to the app language without usable text', () => {
    expect(resolveReplyLanguage([], 'zh')).toBe('zh')
    expect(resolveReplyLanguage(['12345 👍'], 'en')).toBe('latin')
  })
})

describe('recentUserTexts', () => {
  it('returns user texts newest first, including text blocks', () => {
    const messages = [
      { role: 'user', content: 'first' },
      { role: 'assistant', content: 'reply' },
      { role: 'user', content: [{ type: 'text', text: 'second' }, { type: 'image' }] },
      { role: 'user', content: [{ type: 'tool_result', content: 'ignored' }] },
    ]
    expect(recentUserTexts(messages)).toEqual(['second', 'first'])
  })
})
