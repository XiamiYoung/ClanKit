import { describe, it, expect } from 'vitest'
import { createRequire } from 'module'
const require = createRequire(import.meta.url)
const { imageRequestAgents, hasPrunedToolResult, buildJudgeContext } = require('../driver/fixtures.cjs')

describe('image request evidence', () => {
  it('identifies image blocks in sanitized requests for each agent', () => {
    const requests = [
      { agentId: 'writer', input: { messages: [{ content: [{ type: 'image_url', image_url: { url: '[BINARY OMITTED]' } }] }] } },
      { agentId: 'reviewer', input: { messages: [{ content: [{ type: 'image', source: { data: '[BINARY OMITTED]' } }] }] } },
      { agentId: 'reader', input: { contents: [{ parts: [{ inlineData: { mimeType: 'image/png', data: '[BINARY OMITTED]' } }] }] } },
      { agentId: 'other', input: { messages: [{ content: 'writer saw an image' }] } },
      { agentId: 'audio', input: { contents: [{ inlineData: { mimeType: 'audio/wav', data: '[BINARY OMITTED]' } }] } },
    ]
    expect(imageRequestAgents(requests)).toEqual(['writer', 'reviewer', 'reader'])
  })
})

it('prepares judge material for an image attachment, which has no text content', () => {
  const material = buildJudgeContext({ userTurns: [{ text: 'look', attachments: [{ name: 'label.png', type: 'image', preview: 'data:image/png;base64,QUJD' }] }] })
  expect(material).toContain('label.png')
  expect(material).toContain('image attachment')
  expect(material).not.toContain('QUJD')
})

it('finds pruning markers only in tool results in model requests', () => {
  expect(hasPrunedToolResult([{ input: { messages: [{ role: 'user', content: '[Old tool result cleared]' }] } }])).toBe(false)
  expect(hasPrunedToolResult([{ input: { messages: [{ role: 'tool', content: '[Old tool result cleared]' }] } }])).toBe(true)
  expect(hasPrunedToolResult([{ input: { messages: [{ role: 'user', content: [{ type: 'tool_result', content: '[Tool result trimmed: old]' }] }] } }])).toBe(true)
})


describe('summarized steps as pruning evidence', () => {
  const header = '[Note from the app, not from the user: the earlier steps of this task were summarized to save context.'
  const request = (...messages) => ({ input: { messages } })

  it('counts notes the app added to the task instruction', () => {
    expect(hasPrunedToolResult([request({ role: 'user', content: `Read all.\n\n${header} ...]\nnotes` })])).toBe(true)
    expect(hasPrunedToolResult([request({ role: 'user', content: [{ type: 'text', text: 'Read all.' }, { type: 'text', text: `${header} ...]\nnotes` }] })])).toBe(true)
  })

  it('ignores the same words in a reply or a tool result', () => {
    expect(hasPrunedToolResult([request({ role: 'assistant', content: header }, { role: 'tool', content: header })])).toBe(false)
  })
})
