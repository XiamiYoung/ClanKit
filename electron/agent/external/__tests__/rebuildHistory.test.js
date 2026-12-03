// @vitest-environment node
import { describe, it, expect, vi } from 'vitest'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const { summarizeRebuild } = require('../rebuildHistory')

const entry = (text, attachments = []) => ({ text, attachments })

describe('external session history reconstruction', () => {
  it('keeps short histories intact without calling a model', async () => {
    const summarize = vi.fn()
    expect(await summarizeRebuild({ input: { entries: [entry('hello')] }, summarize })).toBeNull()
    expect(summarize).not.toHaveBeenCalled()
  })

  it('summarizes all older segments and retains recent messages and attachments', async () => {
    const oldFile = { name: 'old.txt', path: '/old.txt', type: 'text', content: 'old file content' }
    const recentFile = { name: 'new.png', type: 'image', base64: 'abc' }
    const summarize = vi.fn().mockResolvedValue('preserved decisions')
    const input = { intro: 'intro', entries: [entry('old '.repeat(13000), [oldFile]), entry('recent task', [recentFile])] }
    const result = await summarizeRebuild({ input, summarize })
    expect(summarize.mock.calls.length).toBeGreaterThan(1)
    expect(summarize.mock.calls.map(([arg]) => arg.prompt).join('')).toContain('old file content')
    expect(result.text).toContain('preserved decisions')
    expect(result.text).toContain('/old.txt')
    expect(result.text).toContain('recent task')
    expect(result.attachments).toEqual([recentFile])
  })

  it('fails without a usable summary or when the latest message cannot fit', async () => {
    const input = { entries: [entry('old '.repeat(13000)), entry('recent')] }
    await expect(summarizeRebuild({ input, summarize: null })).rejects.toThrow('utility model')
    await expect(summarizeRebuild({ input, summarize: async () => '' })).rejects.toThrow('complete history summary')
    await expect(summarizeRebuild({ input: { entries: [entry('x'.repeat(50000))] }, summarize: async () => 'ok' })).rejects.toThrow('latest message')
  })
})
